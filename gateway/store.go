package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	errNoPoints      = errors.New("insufficient_points")
	errBudget        = errors.New("budget_exhausted")
	errDuplicate     = errors.New("attempt_already_started")
	errIdentity      = errors.New("invalid_action_owner")
	errRunning       = errors.New("attempt_running")
	errBudgetPending = errors.New("budget_pending")
)

type call struct {
	LeaseVersion  int64
	User          int64
	Action        string
	Node          string
	Step          string
	Number        int
	Authorization string
	Timeout       time.Duration
	ForecastCalls int
	Expire        bool
	Unsent        bool
	Result        []byte
	Uncertain     bool
}

type route struct {
	Source     string
	Provider   string
	Model      string
	URL        string
	Key        string
	Multiplier int64
}

type usage struct {
	Input  int64
	Output int64
	Known  bool
}

func (u usage) tokens() int64 { return u.Input + u.Output }

func pointsForUnits(units int64) int64 {
	const unitsPerPoint = multiplierScale * tokensPerPoint
	return (units + unitsPerPoint - 1) / unitsPerPoint
}

const tokenBudgetPrefix = "platform_tokens:"

func budgetBucket(action string) string {
	return tokenBudgetPrefix + strconv.Itoa(int(sha256.Sum256([]byte(action))[0])%32)
}

func budgetTotals(ctx context.Context, q queryer, day string) (consumed, reserved, forecast int64, err error) {
	err = q.QueryRow(ctx, `SELECT coalesce(sum(consumed),0)::bigint,coalesce(sum(reserved),0)::bigint,
		(SELECT coalesce(sum(budget_forecast),0)::bigint FROM llm_gateway.actions
			WHERE NOT finished AND budget_forecast>0)
		FROM llm_gateway.budgets WHERE day=$1::text::date AND starts_with(bucket,$2)`,
		day, tokenBudgetPrefix).Scan(&consumed, &reserved, &forecast)
	return
}

type store struct {
	db  *pgxpool.Pool
	cfg configuration
}

func (s store) day() string { return time.Now().In(s.cfg.Location).Format(time.DateOnly) }

func ensureWallet(ctx context.Context, tx pgx.Tx, user int64) error {
	_, err := tx.Exec(ctx, "INSERT INTO llm_gateway.wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", user)
	return err
}

// The caller holds the action row lock. Unrounded totals keep point holds
// consistent when one action contains multiple attempts.
func adjustHold(ctx context.Context, tx pgx.Tx, action string, user int64, deltaUnits int64) error {
	var previous, units int64
	if err := tx.QueryRow(ctx, "SELECT held,held_point_units FROM llm_gateway.actions WHERE id=$1", action).Scan(&previous, &units); err != nil {
		return err
	}
	units += deltaUnits
	held := pointsForUnits(units)
	tag, err := tx.Exec(ctx, `UPDATE llm_gateway.wallets SET held=held+$2
		WHERE user_id=$1 AND points-held >= $2`, user, held-previous)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errNoPoints
	}
	_, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET held=$2,held_point_units=$3 WHERE id=$1", action, held, units)
	return err
}

func (s store) reserve(ctx context.Context, c call, r route, upper usage) error {
	bound := upper.tokens()
	var bucket string
	var multiplier int64
	if r.Source == "platform" {
		multiplier = r.Multiplier
		if multiplier > 0 {
			bucket = budgetBucket(c.Action)
		}
	}
	timeout := c.Timeout
	if timeout == 0 {
		timeout = hardTimeout
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if c.LeaseVersion != 0 {
			// A replaced owner may still have a queued goroutine. Fence the
			// reservation as well as the later business checkpoint.
			var owned bool
			if err := tx.QueryRow(ctx, `SELECT state='running' AND version=$2 AND available_at>now() AND user_id=$3
                FROM llm_gateway.jobs WHERE id=$1 FOR SHARE`, c.Action, c.LeaseVersion, c.User).Scan(&owned); err != nil {
				return err
			}
			if !owned {
				return context.Canceled
			}
		}
		var user *int64
		if c.User != 0 {
			user = &c.User
		}
		if _, err := tx.Exec(ctx, "INSERT INTO llm_gateway.actions (id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", c.Action, user); err != nil {
			return err
		}
		var same, finished, budgetStarted bool
		var forecast int64
		var day string
		if err := tx.QueryRow(ctx, `SELECT user_id IS NOT DISTINCT FROM $2,finished,budget_started,budget_forecast,
			to_char(statement_timestamp() AT TIME ZONE $3,'YYYY-MM-DD')
			FROM llm_gateway.actions WHERE id=$1 FOR UPDATE`,
			c.Action, user, s.cfg.Location.String()).Scan(&same, &finished, &budgetStarted, &forecast, &day); err != nil {
			return err
		}
		if !same {
			return errIdentity
		}
		if finished {
			return errDuplicate
		}
		var duplicate, running, ambiguous bool
		err := tx.QueryRow(ctx, `SELECT coalesce(bool_or(number=$4 OR source=$5),false),
			coalesce(bool_or(state='running'),false),coalesce(bool_or(uncertain),false)
            FROM llm_gateway.attempts WHERE action_id=$1 AND node=$2 AND step=$3`,
			c.Action, c.Node, c.Step, c.Number, r.Source).Scan(&duplicate, &running, &ambiguous)
		if err != nil {
			return err
		}
		if ambiguous {
			return errUnknown
		}
		if running {
			return errRunning
		}
		if duplicate {
			return errDuplicate
		}
		if multiplier > 0 {
			if err = ensureWallet(ctx, tx, c.User); err != nil {
				return err
			}
			if err = adjustHold(ctx, tx, c.Action, c.User, bound*multiplier); err != nil {
				if !budgetStarted && errors.Is(err, errNoPoints) {
					consumed, _, _, readErr := budgetTotals(ctx, tx, day)
					if readErr != nil {
						return readErr
					}
					if consumed >= s.cfg.DailyTokenBudget {
						return errBudget
					}
				}
				return err
			}
		}
		if bucket != "" {
			_, err := tx.Exec(ctx, `INSERT INTO llm_gateway.budgets AS b (day,bucket,reserved)
				VALUES ($1::text::date,$2,$3) ON CONFLICT(day,bucket) DO UPDATE SET reserved=b.reserved+excluded.reserved`,
				day, bucket, bound)
			if err != nil {
				return err
			}
		}
		if s.cfg.Inflight > 0 || bucket != "" && !budgetStarted {
			if _, err = tx.Exec(ctx, admissionLock); err != nil {
				return err
			}
		}
		if bucket != "" && !budgetStarted {
			if err = s.checkBudget(ctx, tx, day, bound); err != nil {
				return err
			}
		}
		minute, account, err := s.admitModel(ctx, tx, c, r, bound)
		if err != nil {
			return err
		}
		var forecastUsed int64
		if bucket != "" {
			forecastUsed = bound
			if budgetStarted {
				forecastUsed = min(forecast, bound)
			}
		}
		_, err = tx.Exec(ctx, `WITH authorized AS (
			INSERT INTO llm_gateway.attempts
				(action_id,node,step,number,source,provider,model,bucket,day,billable,reserved_tokens,
				 point_multiplier,recovery_at,rate_minute,rate_account,authorization_id,forecast_used)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::text::date,$10,$11,$12,
				clock_timestamp()+make_interval(secs=>$13),$14,$15,$16,$17) RETURNING action_id
		)
		UPDATE llm_gateway.actions a SET touched_at=now(),budget_started=a.budget_started OR $10,
			budget_forecast=CASE WHEN NOT $10 THEN a.budget_forecast
				WHEN a.budget_started THEN a.budget_forecast-$17 ELSE $18 END
		FROM authorized WHERE a.id=authorized.action_id`,
			c.Action, c.Node, c.Step, c.Number, r.Source, r.Provider, r.Model, bucket, day, multiplier > 0, bound, multiplier,
			(timeout + 20*time.Second).Seconds(), minute, account, c.Authorization, forecastUsed, int64(max(c.ForecastCalls-1, 0))*bound)
		return err
	})
}

func (s store) checkBudget(ctx context.Context, tx pgx.Tx, day string, bound int64) error {
	consumed, reserved, forecast, err := budgetTotals(ctx, tx, day)
	if err != nil {
		return err
	}
	if consumed >= s.cfg.DailyTokenBudget {
		return errBudget
	}
	// The current transaction's reservation is visible to its own check.
	if reserved-bound+forecast >= s.cfg.DailyTokenBudget-consumed {
		return errBudgetPending
	}
	return nil
}

func (s store) complete(ctx context.Context, c call, u usage, billEstimate usage, succeeded, rejected bool) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var user *int64
		if err := tx.QueryRow(ctx, "SELECT user_id FROM llm_gateway.actions WHERE id=$1 FOR UPDATE", c.Action).Scan(&user); err != nil {
			return err
		}
		var day, bucket string
		var reservedTokens, multiplier, forecastUsed int64
		var state string
		var uncertain, expired bool
		var minute *time.Time
		var account *string
		err := tx.QueryRow(ctx, `SELECT day::text,bucket,reserved_tokens,point_multiplier,state,uncertain,
			recovery_at<=clock_timestamp(),rate_minute,rate_account,forecast_used
			FROM llm_gateway.attempts WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4 AND authorization_id=$5 FOR UPDATE`,
			c.Action, c.Node, c.Step, c.Number, c.Authorization).Scan(&day, &bucket, &reservedTokens, &multiplier,
			&state, &uncertain, &expired, &minute, &account, &forecastUsed)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if c.Expire && (state != "running" || !expired) {
			return nil
		}
		if state != "running" {
			if uncertain && succeeded {
				return errUnknown
			}
			return nil
		}
		var in, out *int64
		var budgetCharge int64
		switch {
		case u.Known:
			in, out = &u.Input, &u.Output
			budgetCharge = u.tokens()
		case !rejected:
			// An upstream that may have run without reporting usage consumes its reservation.
			budgetCharge = reservedTokens
			if succeeded && multiplier > 0 {
				in, out = &billEstimate.Input, &billEstimate.Output
			} else {
				in, out = &reservedTokens, new(int64)
			}
		}
		if multiplier > 0 {
			delta := -reservedTokens
			if succeeded && in != nil && out != nil {
				// The provider may exceed the estimate. Bill up to the
				// amount authorized by the wallet, and meter the full usage.
				delta += min(*in+*out, reservedTokens)
			}
			if err = adjustHold(ctx, tx, c.Action, *user, delta*multiplier); err != nil {
				return err
			}
		}
		if bucket != "" {
			_, err = tx.Exec(ctx, `UPDATE llm_gateway.budgets SET reserved=reserved-$3,consumed=consumed+$4
				WHERE day=$1::text::date AND bucket=$2`, day, bucket, reservedTokens, budgetCharge)
			if err != nil {
				return err
			}
		} else {
			budgetCharge = 0
		}
		if c.Unsent && minute != nil && account != nil {
			if _, err = tx.Exec(ctx, admissionLock); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE llm_gateway.model_minute_limits SET requests=requests-1,
				tokens=tokens-CASE WHEN scope=$3 THEN $4 ELSE 0 END
				WHERE minute=$1 AND scope IN ('global',$2,$3)`,
				minute, "user:"+strconv.FormatInt(c.User, 10), *account, reservedTokens)
			if err != nil {
				return err
			}
		}
		if c.Unsent {
			if _, err := tx.Exec(ctx, `DELETE FROM llm_gateway.attempts
				WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4`, c.Action, c.Node, c.Step, c.Number); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `WITH paid AS (SELECT EXISTS(
				SELECT 1 FROM llm_gateway.attempts WHERE action_id=$1 AND billable) AS started)
				UPDATE llm_gateway.actions SET budget_started=paid.started,
					budget_forecast=CASE WHEN paid.started THEN budget_forecast+$2 ELSE 0 END
				FROM paid WHERE id=$1`, c.Action, forecastUsed)
			return err
		}
		state = "failed"
		if succeeded {
			state = "succeeded"
		}
		_, err = tx.Exec(ctx, `UPDATE llm_gateway.attempts SET state=$5,tokens_input=$6,tokens_output=$7,estimated=$8,result=$9,uncertain=$10,budget_charge_tokens=$11
			WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4`, c.Action, c.Node, c.Step, c.Number,
			state, in, out, !u.Known && !rejected, c.Result, c.Uncertain, budgetCharge)
		return err
	})
}

type acceptedAttempt struct {
	Node   string `json:"node"`
	Step   string `json:"step"`
	Number int    `json:"number"`
}

type settlement struct {
	Action   string            `json:"action"`
	User     int64             `json:"user"`
	Accepted []acceptedAttempt `json:"accepted"`
	Finish   bool              `json:"finish"`
	Waive    bool              `json:"-"`
}

func (s store) settle(ctx context.Context, request settlement) (int64, error) {
	var points int64
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return settleTx(ctx, tx, request, &points)
	})
	return points, err
}

func settleTx(ctx context.Context, tx pgx.Tx, request settlement, total *int64) error {
	var points int64
	defer func() { *total = points }()
	var held int64
	var finished, same bool
	var user *int64
	if request.User != 0 {
		user = &request.User
	}
	err := tx.QueryRow(ctx, `SELECT held,finished,points,user_id IS NOT DISTINCT FROM $2
			FROM llm_gateway.actions WHERE id=$1 FOR UPDATE`, request.Action, user).Scan(&held, &finished, &points, &same)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !same {
		return errIdentity
	}
	if finished {
		return nil
	}
	for _, a := range request.Accepted {
		tag, err := tx.Exec(ctx, `UPDATE llm_gateway.attempts a SET accepted=true
				WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4 AND state='succeeded'
				AND NOT EXISTS(SELECT 1 FROM llm_gateway.attempts other WHERE other.action_id=a.action_id
					AND other.node=a.node AND other.step=a.step AND other.number<>a.number AND other.accepted)`,
			request.Action, a.Node, a.Step, a.Number)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errRunning
		}
	}
	if !request.Finish {
		_, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET touched_at=now() WHERE id=$1", request.Action)
		return err
	}
	var running bool
	var units int64
	err = tx.QueryRow(ctx, `SELECT COALESCE(bool_or(state='running'),false),
			COALESCE(sum(least(reserved_tokens,coalesce(tokens_input,0)+coalesce(tokens_output,0))*point_multiplier)
				FILTER (WHERE accepted AND billable),0)::bigint
			FROM llm_gateway.attempts WHERE action_id=$1`, request.Action).Scan(&running, &units)
	if err != nil {
		return err
	}
	if running {
		return errRunning
	}
	points = min(held, pointsForUnits(units))
	if request.Waive {
		points = 0
	}
	if held > 0 {
		_, err = tx.Exec(ctx, "UPDATE llm_gateway.wallets SET held=held-$2,points=points-$3 WHERE user_id=$1",
			request.User, held, points)
		if err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET held=0,held_point_units=0,budget_forecast=0,finished=true,points=$2,touched_at=now() WHERE id=$1",
		request.Action, points)
	return err
}

func (s store) recover(ctx context.Context) error {
	if err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, admissionLock); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "DELETE FROM llm_gateway.model_minute_limits WHERE minute<now()-interval '2 minutes'")
		return err
	}); err != nil {
		return err
	}
	rows, err := s.db.Query(ctx, `SELECT a.action_id, a.node, a.step, a.number, a.authorization_id
		FROM llm_gateway.attempts a WHERE state='running' AND recovery_at<=now() LIMIT 100`)
	if err != nil {
		return err
	}
	var staleAttempts []call
	for rows.Next() {
		var a call
		if err = rows.Scan(&a.Action, &a.Node, &a.Step, &a.Number, &a.Authorization); err != nil {
			rows.Close()
			return err
		}
		staleAttempts = append(staleAttempts, a)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, a := range staleAttempts {
		a.Uncertain, a.Expire = true, true
		if err = s.complete(ctx, a, usage{}, usage{}, false, false); err != nil {
			return fmt.Errorf("recover model attempt: %w", err)
		}
	}
	rows, err = s.db.Query(ctx, `SELECT id,COALESCE(user_id,0) FROM llm_gateway.actions
		WHERE NOT finished AND touched_at < now()-interval '24 hours' AND NOT EXISTS (SELECT 1 FROM llm_gateway.jobs j WHERE j.id=actions.id AND j.state IN ('ready','running')) LIMIT 100`)
	if err != nil {
		return err
	}
	var abandoned []settlement
	for rows.Next() {
		a := settlement{Finish: true, Waive: true}
		if err = rows.Scan(&a.Action, &a.User); err != nil {
			rows.Close()
			return err
		}
		abandoned = append(abandoned, a)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, a := range abandoned {
		if _, err = s.settle(ctx, a); err != nil && !errors.Is(err, errRunning) {
			return err
		}
	}
	return nil
}
