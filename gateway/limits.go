package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

const admissionLock = "SELECT pg_advisory_xact_lock(1377245136, 1)"

// The caller holds the short admission lock across minute boundaries.
func (s store) admitModel(ctx context.Context, tx pgx.Tx, c call, r route, tokens int64) (*time.Time, string, error) {
	if s.cfg.Inflight == 0 {
		// Store-level tests also exercise ledger transitions without limits.
		return nil, "", nil
	}
	var minute time.Time
	var active, userActive int
	err := tx.QueryRow(ctx, `SELECT date_trunc('minute',clock_timestamp()),count(*), count(*) FILTER (WHERE a.user_id=$1)
		FROM llm_gateway.attempts t JOIN llm_gateway.actions a ON a.id=t.action_id
		WHERE t.state='running' AND t.recovery_at>statement_timestamp()`, c.User).Scan(&minute, &active, &userActive)
	if err != nil {
		return nil, "", err
	}
	if active >= s.cfg.Inflight || userActive >= s.cfg.UserInflight {
		return nil, "", errLimited
	}
	account := fmt.Sprintf("account:%x", sha256.Sum256([]byte(r.Provider+"\x00"+r.Key)))
	tag, err := tx.Exec(ctx, `WITH limits(scope, tokens, max_requests, max_tokens) AS (
		VALUES ('global',0::bigint,$1::int,0::bigint),
		       ($2,0,$3::int,0), ($4,$5::bigint,$6::int,$7::bigint)
	)
	INSERT INTO llm_gateway.model_minute_limits AS counters (scope,minute,requests,tokens)
	SELECT scope,$8,1,tokens FROM limits WHERE max_tokens=0 OR tokens<=max_tokens
	ON CONFLICT (scope) DO UPDATE SET minute=excluded.minute,
		requests=CASE WHEN counters.minute=excluded.minute THEN counters.requests+1 ELSE 1 END,
		tokens=CASE WHEN counters.minute=excluded.minute THEN counters.tokens+excluded.tokens ELSE excluded.tokens END
	WHERE counters.minute<>excluded.minute OR (
		counters.requests < (SELECT max_requests FROM limits WHERE scope=excluded.scope)
		AND (excluded.tokens=0 OR counters.tokens+excluded.tokens <=
			(SELECT max_tokens FROM limits WHERE scope=excluded.scope)))`,
		s.cfg.RPM, "user:"+strconv.FormatInt(c.User, 10), s.cfg.UserRPM,
		account, tokens, s.cfg.AccountRPM, s.cfg.AccountTPM, minute)
	if err == nil && tag.RowsAffected() != 3 {
		return nil, "", errLimited
	}
	return &minute, account, err
}
