package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"log/slog"
	"reflect"
	"runtime/debug"
	"strconv"
	"sync"
	"time"
	"ynfight/gateway/internal/workflow"
)

const defaultContentAttempts = 2

// Per-node overrides for content-invalid regeneration attempts (total attempts).
var nodeContentAttempts = map[string]int{}

func contentAttempts(node string) int {
	if n := nodeContentAttempts[node]; n > 0 {
		return n
	}
	return defaultContentAttempts
}

func zeroValue(v any) {
	rv := reflect.ValueOf(v)
	if rv.Kind() == reflect.Pointer && !rv.IsNil() {
		rv.Elem().Set(reflect.Zero(rv.Elem().Type()))
	}
}

type object = map[string]any

type job struct {
	ID, Kind, Target string
	User, Version    int64
	Payload          object
	ForecastCalls    int
	FailureReason    string
}

// Only short transactions hold a claim lock. A later owner fences every write.
func (s *server) checkpoint(ctx context.Context, j job, accepted []acceptedAttempt, final string, save func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.store.db, func(tx pgx.Tx) error {
		var valid bool
		err := tx.QueryRow(ctx, `SELECT state='running' AND version=$2 AND available_at>now() FROM llm_gateway.jobs WHERE id=$1 FOR UPDATE`, j.ID, j.Version).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return context.Canceled
		}
		if save != nil {
			if err = save(tx); err != nil {
				return err
			}
		}
		if len(accepted) > 0 || final != "" {
			var cost int64
			waive := final == "failed"
			if final == "done" && j.Kind == "battle" {
				result, e := loadBattle(ctx, tx, j.Target)
				if e != nil {
					return e
				}
				waive = !deliveredNarration(result, j.User)
			}
			if err = settleTx(ctx, tx, settlement{Action: j.ID, User: j.User, Accepted: accepted, Finish: final != "", Waive: waive}, &cost); err != nil {
				return err
			}
		}
		if final != "" {
			_, err = tx.Exec(ctx, `UPDATE llm_gateway.jobs SET state=$2,available_at=now(),payload='{}',
				last_error=CASE WHEN $2='failed' THEN coalesce(nullif($3,''),'operation_failed') END WHERE id=$1`,
				j.ID, final, j.FailureReason)
		}
		return err
	})
}

func (s *server) claim(ctx context.Context) (job, error) {
	var j job
	err := s.store.db.QueryRow(ctx, `WITH candidate AS (
 SELECT id FROM llm_gateway.jobs WHERE state IN ('ready','running') AND available_at<=now()
 ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE llm_gateway.jobs j SET version=version+1,state='running',available_at=now()+interval '90 seconds'
 FROM candidate WHERE j.id=candidate.id RETURNING j.id,j.kind,j.target,j.user_id,j.version,j.payload`).Scan(&j.ID, &j.Kind, &j.Target, &j.User, &j.Version, &j.Payload)
	return j, err
}

func (s *server) runJobs(ctx context.Context) {
	var wg sync.WaitGroup
	defer wg.Wait()
	capacity := make(chan struct{}, s.cfg.Inflight)
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		select {
		case capacity <- struct{}{}:
		case <-ctx.Done():
			return
		}
		j, err := s.claim(ctx)
		if err != nil {
			<-capacity
			if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
				slog.Error("job claim failed", "error", err)
			}
			timer.Reset(200 * time.Millisecond)
			continue
		}
		wg.Go(func() {
			defer func() {
				<-capacity
				if v := recover(); v != nil {
					slog.Error("workflow panic", "kind", j.Kind, "stack", string(debug.Stack()))
				}
			}()
			s.stats.jobs.Add(1)
			defer s.stats.jobs.Add(-1)
			s.runOne(ctx, j)
		})
		timer.Reset(0)
	}
}

func (s *server) runOne(parent context.Context, j job) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	go func() {
		t := time.NewTicker(25 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				tag, err := s.store.db.Exec(ctx, `UPDATE llm_gateway.jobs SET available_at=now()+interval '90 seconds'
 WHERE id=$1 AND version=$2 AND state='running' AND available_at>now()`, j.ID, j.Version)
				if err != nil || tag.RowsAffected() != 1 {
					cancel()
					return
				}
			}
		}
	}()
	var err error
	switch j.Kind {
	case "ability":
		err = s.understand(ctx, j)
	case "battle":
		err = s.battle(ctx, j)
	case "guess", "verify", "inquiry":
		err = s.guess(ctx, j)
	case "remove_account":
		err = s.checkpoint(ctx, j, nil, "done", func(tx pgx.Tx) error { return removeAccount(ctx, tx, j.User) })
	default:
		err = s.checkpoint(ctx, j, nil, "failed", nil)
	}
	if err == nil || ctx.Err() != nil {
		return
	}
	if errors.Is(err, errWalletPending) {
		_, err = s.store.db.Exec(ctx, `UPDATE llm_gateway.jobs SET state='ready',available_at=now()+interval '2 seconds'
			WHERE id=$1 AND version=$2 AND state='running'`, j.ID, j.Version)
		if err == nil {
			return
		}
	}
	slog.Warn("workflow checkpoint failed", "kind", j.Kind, "id", j.ID, "error", err)
	_, _ = s.store.db.Exec(ctx, `UPDATE llm_gateway.jobs SET available_at=now()+interval '10 seconds',last_error='checkpoint_failed'
 WHERE id=$1 AND version=$2 AND state='running'`, j.ID, j.Version)
}

func removeAccount(ctx context.Context, tx pgx.Tx, user int64) error {
	if _, err := tx.Exec(ctx, "UPDATE llm_gateway.wallets SET active_profile=NULL WHERE user_id=$1", user); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "DELETE FROM llm_gateway.profiles WHERE user_id=$1", user)
	return err
}

func (s *server) model(ctx context.Context, j job, node, step string, params map[string]string, frame func(string), out any, validate func() error) (acceptedAttempt, error) {
	b, err := workflow.Render(node, params)
	if err != nil {
		return acceptedAttempt{}, err
	}
	var last error
	for number := 0; number < contentAttempts(node); number++ {
		a := acceptedAttempt{Node: node, Step: step, Number: number}
		value, err := s.request(ctx, j, a, b, "", frame)
		if err != nil {
			// Upstream failures after Bifrost retries are fatal for this node;
			// only a transported-but-unusable response is regenerated here.
			return acceptedAttempt{}, err
		}
		extracted, err := workflow.Extract(node, value)
		if err != nil {
			last = err
			continue
		}
		zeroValue(out)
		if err = json.Unmarshal(extracted, out); err != nil {
			last = err
			continue
		}
		if validate != nil {
			if err = validate(); err != nil {
				last = err
				continue
			}
		}
		return a, nil
	}
	return acceptedAttempt{}, last
}

func (s *server) request(ctx context.Context, j job, a acceptedAttempt, b any, role string, frame func(string)) ([]byte, error) {
	start := time.Now()
	input, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	var payload map[string]json.RawMessage
	if err = json.Unmarshal(input, &payload); err != nil {
		return nil, err
	}
	c := call{LeaseVersion: j.Version, Action: j.ID, Node: a.Node, Step: a.Step, Number: a.Number, User: j.User, ForecastCalls: j.ForecastCalls}
	raw, err := s.execute(ctx, c, payload, role, func(data []byte) error {
		if frame != nil {
			var event struct {
				Choices []struct{ Delta struct{ Content string } }
			}
			if e := json.Unmarshal(data, &event); e != nil {
				return e
			}
			for _, ch := range event.Choices {
				if ch.Delta.Content != "" {
					frame(ch.Delta.Content)
				}
			}
		}
		return nil
	})
	kind := "scenario"
	switch j.Kind {
	case "ability":
		kind = "background"
	case "guess", "verify", "inquiry":
		kind = "guess"
	}
	status := "ok"
	if err != nil {
		status = "fail"
		raw = nil
	}
	_, traceErr := s.store.db.Exec(ctx, `INSERT INTO llm_traces(kind,operation,status,trace_id,request_json,response_json,latency_ms,tokens_input,tokens_output)
 SELECT $1,$2,$3,$4,$5::json,$6::json,$7,coalesce(t.tokens_input,0),coalesce(t.tokens_output,0) FROM (SELECT 1) seed LEFT JOIN llm_gateway.attempts t
 ON t.action_id=$8 AND t.node=$2 AND t.step=$9 AND t.number=$10`, kind, c.Node, status, j.Target, input, raw, time.Since(start).Milliseconds(), c.Action, c.Step, c.Number)
	if traceErr != nil {
		slog.Warn("trace write failed", "node", c.Node, "error", traceErr)
	}
	return raw, err
}

func (s *server) understand(ctx context.Context, j job) error {
	var name, effect, detail string
	rev, _ := strconv.ParseInt(str(j.Payload, "revision"), 10, 64)
	err := s.store.db.QueryRow(ctx, `SELECT name,effect,detail FROM abilities WHERE id=$1 AND owner_id=$2 AND understanding_revision=$3`, j.Target, j.User, rev).Scan(&name, &effect, &detail)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.checkpoint(ctx, j, nil, "done", nil)
	}
	if err != nil {
		return err
	}
	type phase struct {
		Present *bool  `json:"present"`
		Text    string `json:"text"`
	}
	var slot struct {
		Verdict struct {
			Zero    *bool    `json:"zero_phase"`
			Sources []string `json:"source_phases"`
			Summary *string  `json:"summary"`
		} `json:"verdict"`
		Pre  phase `json:"pre"`
		Mid  phase `json:"mid"`
		Post phase `json:"post"`
	}
	a, err := s.model(ctx, j, "understanding", "slot", map[string]string{"name": name, "effect": effect, "detail": detail}, nil, &slot, func() error {
		if slot.Verdict.Zero == nil || slot.Verdict.Sources == nil || slot.Verdict.Summary == nil || slot.Pre.Present == nil || slot.Mid.Present == nil || slot.Post.Present == nil {
			return errors.New("invalid understanding")
		}
		return nil
	})
	if errors.Is(err, errExecutionPending) || errors.Is(err, context.Canceled) || ctx.Err() != nil {
		return err
	}
	if err != nil {
		j.FailureReason = failureReason(err)
		return s.checkpoint(ctx, j, nil, "failed", nil)
	}
	result, _ := json.Marshal(slot)
	err = s.checkpoint(ctx, j, []acceptedAttempt{a}, "done", func(tx pgx.Tx) error {
		tag, e := tx.Exec(ctx, `UPDATE abilities SET understanding=$1,updated_at=now() WHERE id=$2 AND owner_id=$3 AND understanding_revision=$4 AND name=$5 AND effect=$6 AND detail=$7`, string(result), j.Target, j.User, rev, name, effect, detail)
		if e == nil && tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		return e
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return s.checkpoint(ctx, j, nil, "done", nil)
	}
	return err
}
