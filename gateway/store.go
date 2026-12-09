package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	errNoPoints  = errors.New("insufficient_points")
	errBudget    = errors.New("budget_exhausted")
	errDuplicate = errors.New("attempt_already_started")
	errIdentity  = errors.New("invalid_action_owner")
	errRunning   = errors.New("attempt_running")
)

type call struct {
	User   int64
	Action string
	Node   string
	Step   string
	Number int
	Kind   string
}

type route struct {
	Source   string
	Provider string
	Model    string
	URL      string
	Key      string
	Rate     tariff
	Bucket   string
	Billable bool
}

type usage struct {
	Input  int64
	Output int64
	Cached int64
	Known  bool
}

func (r tariff) cost(u usage) int64 {
	cached := min(u.Input, max(int64(0), u.Cached))
	return ((u.Input-cached)*r.Input + cached*r.Cached + u.Output*r.Output + 999_999) / 1_000_000
}

func pointsFor(cost int64) int64 { return (cost + microsPerPoint - 1) / microsPerPoint }

type store struct {
	db  *pgxpool.Pool
	cfg configuration
}

// Reserve and completion must lock these rows in identical order. A single
// UPDATE with an OR predicate visits tuples in heap order, which can change
// as PostgreSQL rewrites them under load.
func budgetBuckets(bucket string) []string {
	if bucket == "global" {
		return []string{"global"}
	}
	return []string{"global", bucket}
}

func (s store) day() string { return time.Now().In(s.cfg.Location).Format(time.DateOnly) }

func ensureWallet(ctx context.Context, tx pgx.Tx, user int64) error {
	_, err := tx.Exec(ctx, "INSERT INTO llm_gateway.wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", user)
	return err
}

func (s store) reserve(ctx context.Context, c call, r route, bound int64) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		day := s.day()
		var user *int64
		if c.User != 0 {
			user = &c.User
		}
		if _, err := tx.Exec(ctx, "INSERT INTO llm_gateway.actions (id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", c.Action, user); err != nil {
			return err
		}
		var same, finished bool
		if err := tx.QueryRow(ctx, "SELECT user_id IS NOT DISTINCT FROM $2,finished FROM llm_gateway.actions WHERE id=$1 FOR UPDATE", c.Action, user).Scan(&same, &finished); err != nil {
			return err
		}
		if !same {
			return errIdentity
		}
		if finished {
			return errDuplicate
		}
		var duplicate bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM llm_gateway.attempts
			WHERE action_id=$1 AND node=$2 AND step=$3 AND (number=$4 OR source=$5))`,
			c.Action, c.Node, c.Step, c.Number, r.Source).Scan(&duplicate)
		if err != nil {
			return err
		}
		if duplicate {
			return errDuplicate
		}
		if r.Billable {
			if err = ensureWallet(ctx, tx, c.User); err != nil {
				return err
			}
			hold := pointsFor(bound)
			tag, err := tx.Exec(ctx, `UPDATE llm_gateway.wallets SET held=held+$2
				WHERE user_id=$1 AND points-held >= $2`, c.User, hold)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return errNoPoints
			}
			if _, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET held=held+$2 WHERE id=$1", c.Action, hold); err != nil {
				return err
			}
		}
		if r.Source == "platform" {
			for _, bucket := range budgetBuckets(r.Bucket) {
				_, err = tx.Exec(ctx, "INSERT INTO llm_gateway.budgets (day,bucket) VALUES ($1::text::date,$2) ON CONFLICT DO NOTHING", day, bucket)
				if err != nil {
					return err
				}
				tag, err := tx.Exec(ctx, `UPDATE llm_gateway.budgets SET reserved=reserved+$3
					WHERE day=$1::text::date AND bucket=$2 AND consumed+reserved+$3 <= $4`, day, bucket, bound, s.cfg.Budgets[bucket])
				if err != nil {
					return err
				}
				if tag.RowsAffected() != 1 {
					return errBudget
				}
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO llm_gateway.attempts
			(action_id,node,step,number,source,provider,model,bucket,day,reserved,billable)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::text::date,$10,$11)`,
			c.Action, c.Node, c.Step, c.Number, r.Source, r.Provider, r.Model, r.Bucket, day, bound, r.Billable)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET touched_at=now() WHERE id=$1", c.Action)
		return err
	})
}

func (s store) complete(ctx context.Context, c call, r route, u usage, billEstimate usage, succeeded, rejected bool) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var user *int64
		if err := tx.QueryRow(ctx, "SELECT user_id FROM llm_gateway.actions WHERE id=$1 FOR UPDATE", c.Action).Scan(&user); err != nil {
			return err
		}
		var day string
		var reserve int64
		var billable bool
		err := tx.QueryRow(ctx, `SELECT day::text,reserved,billable FROM llm_gateway.attempts
			WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4 AND state='running' FOR UPDATE`,
			c.Action, c.Node, c.Step, c.Number).Scan(&day, &reserve, &billable)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var charge int64
		estimated := !u.Known && !rejected
		var in, out *int64
		switch {
		case u.Known:
			in, out = &u.Input, &u.Output
			charge = r.Rate.cost(u)
		case succeeded && r.Source == "platform":
			in, out = &billEstimate.Input, &billEstimate.Output
			charge = min(reserve, r.Rate.cost(billEstimate))
		case !rejected:
			charge = reserve
		}
		if billable && (!succeeded || charge < reserve) {
			retained := int64(0)
			if succeeded {
				retained = pointsFor(charge)
			}
			release := pointsFor(reserve) - retained
			if _, err := tx.Exec(ctx, "UPDATE llm_gateway.wallets SET held=held-$2 WHERE user_id=$1", user, release); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "UPDATE llm_gateway.actions SET held=held-$2 WHERE id=$1", c.Action, release); err != nil {
				return err
			}
		}
		if r.Source == "platform" {
			// Missing vendor usage occupies the full budget reservation even when
			// the estimate presented to the player is lower.
			budgetCharge := charge
			if estimated {
				budgetCharge = reserve
			}
			for _, bucket := range budgetBuckets(r.Bucket) {
				_, err = tx.Exec(ctx, `UPDATE llm_gateway.budgets SET reserved=reserved-$3,consumed=consumed+$4
					WHERE day=$1::text::date AND bucket=$2`, day, bucket, reserve, budgetCharge)
				if err != nil {
					return err
				}
			}
		}
		state := "failed"
		if succeeded {
			state = "succeeded"
		}
		_, err = tx.Exec(ctx, `UPDATE llm_gateway.attempts SET state=$5,charged=$6,tokens_input=$7,tokens_output=$8,estimated=$9
			WHERE action_id=$1 AND node=$2 AND step=$3 AND number=$4`, c.Action, c.Node, c.Step, c.Number,
			state, min(charge, reserve), in, out, estimated)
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
}

func (s store) settle(ctx context.Context, request settlement) (int64, error) {
	var points int64
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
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
		var charge int64
		err = tx.QueryRow(ctx, `SELECT COALESCE(bool_or(state='running'),false),
			COALESCE(sum(charged) FILTER (WHERE accepted AND billable),0)::bigint
			FROM llm_gateway.attempts WHERE action_id=$1`, request.Action).Scan(&running, &charge)
		if err != nil {
			return err
		}
		if running {
			return errRunning
		}
		points = min(held, pointsFor(charge))
		if held > 0 {
			_, err = tx.Exec(ctx, "UPDATE llm_gateway.wallets SET held=held-$2,points=points-$3 WHERE user_id=$1",
				request.User, held, points)
			if err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, "UPDATE llm_gateway.actions SET held=0,finished=true,points=$2,touched_at=now() WHERE id=$1",
			request.Action, points)
		return err
	})
	return points, err
}

func (s store) recover(ctx context.Context) error {
	rows, err := s.db.Query(ctx, `SELECT a.action_id, a.node, a.step, a.number, a.source, a.bucket
		FROM llm_gateway.attempts a WHERE state='running' AND created_at < now()-interval '5 minutes' LIMIT 100`)
	if err != nil {
		return err
	}
	type stale struct {
		call
		route
	}
	var staleAttempts []stale
	for rows.Next() {
		var a stale
		if err = rows.Scan(&a.Action, &a.Node, &a.Step, &a.Number, &a.Source, &a.Bucket); err != nil {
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
		if err = s.complete(ctx, a.call, a.route, usage{}, usage{}, false, false); err != nil {
			return fmt.Errorf("recover model attempt: %w", err)
		}
	}
	rows, err = s.db.Query(ctx, `SELECT id,COALESCE(user_id,0) FROM llm_gateway.actions
		WHERE NOT finished AND touched_at < now()-interval '24 hours' LIMIT 100`)
	if err != nil {
		return err
	}
	var abandoned []settlement
	for rows.Next() {
		a := settlement{Finish: true}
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
