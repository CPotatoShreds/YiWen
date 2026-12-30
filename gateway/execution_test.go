package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func testServer(t *testing.T) *server {
	t.Helper()
	dsn := os.Getenv("LLM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set LLM_TEST_DATABASE_URL to an isolated migrated database")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	cfg := configuration{EncryptionKey: bytes.Repeat([]byte{1}, 32), Location: time.UTC, DailyTokenBudget: 1 << 50}
	return &server{cfg: cfg, store: store{db: db, cfg: cfg}}
}
func testCache(t *testing.T) *redis.Client {
	t.Helper()
	url := os.Getenv("LLM_TEST_REDIS_URL")
	if url == "" {
		t.Skip("requires isolated Redis")
	}
	opts, err := redis.ParseURL(url)
	if err != nil {
		t.Fatal(err)
	}
	client := redis.NewClient(opts)
	t.Cleanup(func() { client.Close() })
	return client
}

func TestFencingReplayAndUnknownCost(t *testing.T) {
	s := testServer(t)
	db, ctx := s.store.db, t.Context()
	uid := time.Now().UnixNano()
	j := job{ID: "test:" + uuid.NewString(), Target: uuid.NewString(), User: uid, Kind: "ability"}
	if _, err := s.store.wallet(ctx, uid, true); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return enqueue(ctx, tx, j) }); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "UPDATE llm_gateway.jobs SET available_at='-infinity' WHERE id=$1", j.ID); err != nil {
		t.Fatal(err)
	}
	original, err := s.claim(ctx)
	if err != nil || original.ID != j.ID {
		t.Fatal(err, original)
	}
	if _, err := db.Exec(ctx, "UPDATE llm_gateway.jobs SET available_at='-infinity' WHERE id=$1", j.ID); err != nil {
		t.Fatal(err)
	}
	next, err := s.claim(ctx)
	if err != nil || next.Version != 2 || next.ID != j.ID {
		t.Fatal(next, err)
	}
	if err = s.checkpoint(ctx, original, nil, "done", func(pgx.Tx) error { t.Fatal("stale writer ran"); return nil }); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	r := route{Source: "platform", Multiplier: multiplierScale}
	c := call{Action: j.ID, User: uid, Node: "understanding", Step: "slot"}
	c.LeaseVersion = original.Version
	if err = s.store.reserve(ctx, c, r, usage{Input: 400}); !errors.Is(err, context.Canceled) {
		t.Fatalf("stale lease reserved: %v", err)
	}
	c.LeaseVersion = next.Version
	if err = s.store.reserve(ctx, c, r, usage{Input: 400}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.replay(ctx, c); !errors.Is(err, errRunning) {
		t.Fatalf("in-flight result should remain pending: %v", err)
	}
	arrived := make(chan error, 1)
	go func(attempt call) {
		raw, err := s.awaitAttempt(ctx, attempt)
		if err == nil && string(raw) != "secret-result" {
			err = fmt.Errorf("unexpected replay value %q", raw)
		}
		arrived <- err
	}(c)
	c.Result, err = s.store.seal(uid, resultKey(c), "secret-result")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.store.complete(ctx, c, usage{Known: true, Input: 300}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	if err = <-arrived; err != nil {
		t.Fatal(err)
	}
	raw, err := s.execute(ctx, c, nil, "", nil)
	if err != nil || string(raw) != "secret-result" {
		t.Fatalf("replay: %q %v", raw, err)
	}
	if s.stats.replayed.Load() != 1 || s.stats.rejected.Load() != 0 || s.stats.admitted.Load() != 0 || s.stats.total.Load() != 0 {
		t.Fatal("replay counted as a new upstream request")
	}
	a := []acceptedAttempt{{Node: c.Node, Step: c.Step}}
	rollback := errors.New("injected business failure")
	if err = s.checkpoint(ctx, next, a, "done", func(pgx.Tx) error { return rollback }); !errors.Is(err, rollback) {
		t.Fatal(err)
	}
	if err = s.checkpoint(ctx, next, a, "", nil); err != nil {
		t.Fatal(err)
	}
	c.Step = "lost"
	c.Result = nil
	if err = s.store.reserve(ctx, c, r, usage{Input: 1200}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.replay(ctx, c); !errors.Is(err, errRunning) {
		t.Fatal(err)
	}
	if _, err = db.Exec(ctx, "UPDATE llm_gateway.attempts SET recovery_at=now()-interval '1 second' WHERE action_id=$1 AND step='lost'", j.ID); err != nil {
		t.Fatal(err)
	}
	if err = s.store.recover(ctx); err != nil {
		t.Fatal(err)
	}
	w, err := s.store.wallet(ctx, uid, false)
	if err != nil || w.Available != checkinPoints {
		t.Fatalf("unsettled attempt changed the wallet: %+v %v", w, err)
	}
	c.Number = 1
	if err = s.store.reserve(ctx, c, route{Source: "personal"}, usage{}); !errors.Is(err, errUnknown) {
		t.Fatalf("ambiguous retry: %v", err)
	}
	if err = s.checkpoint(ctx, next, nil, "done", nil); err != nil {
		t.Fatal(err)
	}
	w, err = s.store.wallet(ctx, uid, false)
	if err != nil || w.Available != checkinPoints-1 || w.Points != w.Available {
		t.Fatalf("settlement: %+v %v", w, err)
	}
}

func TestGuessBoundsAndHistoricalReplay(t *testing.T) {
	for _, text := range []string{strings.Repeat("字", 1000), strings.Repeat("甲，", 32)} {
		if _, err := newGuessAtoms(text); err != nil {
			t.Fatal(err)
		}
	}
	long := strings.Repeat("甲，", 33)
	if _, err := newGuessAtoms(long); err == nil || len(splitAtoms(long)) != 33 {
		t.Fatal("new guess limit must not truncate old operations")
	}
	if validLevel(nil) {
		t.Fatal("null body accepted")
	}
}

func TestSettlementRoundsOnce(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	uid := time.Now().UnixNano()
	id := "test:" + uuid.NewString()
	if _, err := s.store.wallet(ctx, uid, true); err != nil {
		t.Fatal(err)
	}
	r := route{Source: "platform", Multiplier: multiplierScale}
	var accepted []acceptedAttempt
	for i := range 20 {
		c := call{Action: id, User: uid, Node: "guess_pair", Step: fmt.Sprint(i)}
		if err := s.store.reserve(ctx, c, r, usage{Input: 20}); err != nil {
			t.Fatal(err)
		}
		if err := s.store.complete(ctx, c, usage{Known: true, Input: 10}, usage{}, true, false); err != nil {
			t.Fatal(err)
		}
		accepted = append(accepted, acceptedAttempt{Node: c.Node, Step: c.Step})
	}
	w, err := s.store.wallet(ctx, uid, false)
	if err != nil || w.Available != checkinPoints {
		t.Fatal(w, err)
	}
	if n, err := s.store.settle(ctx, settlement{Action: id, User: uid, Accepted: accepted, Finish: true}); err != nil || n != 1 {
		t.Fatal(n, err)
	}

}

func TestAdmissionRollsBackLimitsAndReleasesUnsent(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	s.store.cfg.RPM, s.store.cfg.Inflight = 100000, 100000
	s.store.cfg.UserRPM, s.store.cfg.UserInflight = 1, 1
	s.store.cfg.AccountRPM, s.store.cfg.AccountTPM = 1, 1000
	c := call{Action: "admission:" + uuid.NewString(), User: time.Now().UnixNano(), Node: "test", Authorization: uuid.NewString()}
	r := route{Source: "platform", Key: c.Action, Multiplier: multiplierScale}
	bound := usage{Input: 100}
	if err := s.store.reserve(ctx, c, r, bound); !errors.Is(err, errNoPoints) {
		t.Fatalf("empty wallet: %v", err)
	}
	if _, err := s.store.wallet(ctx, c.User, true); err != nil {
		t.Fatal(err)
	}
	if err := s.store.reserve(ctx, c, r, bound); err != nil {
		t.Fatalf("wallet rejection must not use the minute limit: %v", err)
	}
	next := c
	next.Step = "next"
	if err := s.store.reserve(ctx, next, r, bound); !errors.Is(err, errLimited) {
		t.Fatalf("second grant must respect the shared limits: %v", err)
	}
	c.Unsent = true
	if err := s.store.complete(ctx, c, usage{}, usage{}, false, true); err != nil {
		t.Fatal(err)
	}
	released := c
	c.Unsent, c.Authorization = false, uuid.NewString()
	if err := s.store.reserve(ctx, c, r, bound); err != nil {
		t.Fatalf("proven unsent should release the authorization and allow a replacement attempt: %v", err)
	}
	if err := s.store.complete(ctx, released, usage{}, usage{}, false, true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.replay(ctx, c); !errors.Is(err, errRunning) {
		t.Fatalf("old release replay touched the replacement authorization: %v", err)
	}
	s.store.cfg.DailyTokenBudget = 0
	next.Action += ":new"
	next.User++
	if err := s.store.reserve(ctx, next, r, bound); !errors.Is(err, errBudget) {
		t.Fatalf("exhaustion takes precedence over wallet and minute limits: %v", err)
	}
	if err := s.store.complete(ctx, c, usage{Input: 300, Known: true}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	points, err := s.store.settle(ctx, settlement{
		Action: c.Action, User: c.User, Finish: true,
		Accepted: []acceptedAttempt{{Node: c.Node, Step: c.Step}},
	})
	if err != nil || points != 1 {
		t.Fatalf("accepted points=%d err=%v", points, err)
	}
	var charged int64
	if err := s.store.db.QueryRow(ctx, `SELECT budget_charge_tokens FROM llm_gateway.attempts WHERE action_id=$1`, c.Action).Scan(&charged); err != nil || charged != 300 {
		t.Fatalf("platform usage=%d err=%v", charged, err)
	}
}

func TestInkSettlementAllowsOneActionToOverdraw(t *testing.T) {
	s := testServer(t).store
	ctx := t.Context()
	user := time.Now().UnixNano()
	if _, err := s.db.Exec(ctx, `INSERT INTO llm_gateway.wallets (user_id,points) VALUES ($1,1)`, user); err != nil {
		t.Fatal(err)
	}
	r := route{Source: "platform", Multiplier: multiplierScale}
	bound := usage{Input: 2_000}
	type admissionResult struct {
		call call
		err  error
	}
	results := make(chan admissionResult, 2)
	for range 2 {
		go func() {
			c := call{Action: "overdraw:" + uuid.NewString(), User: user, Node: "test", Step: "first"}
			results <- admissionResult{c, s.reserve(ctx, c, r, bound)}
		}()
	}
	first, next := <-results, <-results
	if first.err != nil {
		first, next = next, first
	}
	if first.err != nil || !errors.Is(next.err, errWalletPending) {
		t.Fatalf("concurrent admissions: first=%v next=%v", first.err, next.err)
	}
	if err := s.complete(ctx, first.call, usage{Input: 3_100, Known: true}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	later := first.call
	later.Step = "last"
	if err := s.reserve(ctx, later, r, bound); err != nil {
		t.Fatalf("in-flight action must finish: %v", err)
	}
	if err := s.complete(ctx, later, usage{}, usage{Input: 400}, true, false); err != nil {
		t.Fatal(err)
	}
	req := settlement{Action: later.Action, User: user, Finish: true, Accepted: []acceptedAttempt{
		{Node: later.Node, Step: "first"}, {Node: later.Node, Step: later.Step},
	}}
	for range 2 {
		if points, err := s.settle(ctx, req); err != nil || points != 4 {
			t.Fatalf("settlement=%d err=%v", points, err)
		}
	}
	if w, err := s.wallet(ctx, user, false); err != nil || w.Points != -3 || w.Available != -3 {
		t.Fatalf("overdrawn wallet: %+v %v", w, err)
	}
	if err := s.reserve(ctx, next.call, r, bound); !errors.Is(err, errNoPoints) {
		t.Fatalf("new paid action should be blocked: %v", err)
	}
	free := next.call
	free.Action += ":free"
	if err := s.reserve(ctx, free, route{Source: "platform"}, bound); err != nil {
		t.Fatalf("zero-rate action should be admitted: %v", err)
	}
	if w, err := s.wallet(ctx, user, true); err != nil || w.Points != checkinPoints-3 {
		t.Fatalf("check-in should first cover debt: %+v %v", w, err)
	}
	if err := s.reserve(ctx, next.call, r, bound); err != nil {
		t.Fatalf("paid action should resume with positive balance: %v", err)
	}
	next.call.Unsent = true
	if err := s.complete(ctx, next.call, usage{}, usage{}, false, true); err != nil {
		t.Fatal(err)
	}
}

func TestPlatformUsageKeepsAuthorizationDayAcrossMidnight(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	previous, _ := time.LoadLocation("Etc/GMT+12")
	next, _ := time.LoadLocation("Pacific/Kiritimati")
	s.store.cfg.Location = previous
	c := call{Action: "midnight:" + uuid.NewString(), User: time.Now().UnixNano(), Node: "test"}
	if _, err := s.store.wallet(ctx, c.User, true); err != nil {
		t.Fatal(err)
	}
	r := route{Source: "platform", Multiplier: multiplierScale}
	if err := s.store.reserve(ctx, c, r, usage{Input: 100}); err != nil {
		t.Fatal(err)
	}
	s.store.cfg.Location = next
	s.store.cfg.DailyTokenBudget = 0
	if err := s.store.complete(ctx, c, usage{Input: 30, Known: true}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	later := c
	later.Step = "later"
	if err := s.store.reserve(ctx, later, r, usage{Input: 100}); err != nil {
		t.Fatalf("cross-date continuation lost its grant: %v", err)
	}
	if err := s.store.complete(ctx, later, usage{}, usage{}, false, true); err != nil {
		t.Fatal(err)
	}
	var distinctDays int
	var charged int64
	if err := s.store.db.QueryRow(ctx, `SELECT count(DISTINCT day),sum(budget_charge_tokens)
		FROM llm_gateway.attempts WHERE action_id=$1`, c.Action).Scan(&distinctDays, &charged); err != nil || distinctDays != 2 || charged != 30 {
		t.Fatalf("distinct days=%d, charged=%d, err=%v", distinctDays, charged, err)
	}
}

func TestSnapshotGapAndSubscriberIsolation(t *testing.T) {
	ctx := t.Context()
	a, b := server{streams: testCache(t)}, server{streams: testCache(t)}
	j := job{Target: uuid.NewString(), Version: 1}
	send := a.sender(ctx, j, "global")
	send("prefix")
	e := streamEvent{ID: j.Target, Side: "challenger", Type: "deduction_chunk"}
	if err := a.streams.Del(ctx, e.key()).Err(); err != nil {
		t.Fatal(err)
	}
	send("tail")
	snap, ok := b.snapshotEvent(ctx, e)
	if !ok || snap.Text != "prefixtail" || snap.Sequence != 2 {
		t.Fatal(snap)
	}
	j.Version++
	newer := b.sender(ctx, j, "global")
	newer("replacement")
	send("stale")
	snap, ok = a.snapshotEvent(ctx, e)
	if !ok || snap.Text != "replacement" {
		t.Fatal(snap)
	}
	slow := &subscriber{side: "both", unlocked: true, queue: make(chan streamEvent, 1)}
	locked := &subscriber{side: "challenger", queue: make(chan streamEvent, 1)}
	defer a.hub.subscribe(j.Target, slow)()
	defer a.hub.subscribe(j.Target, locked)()
	a.hub.deliver(snap)
	a.hub.deliver(snap)
	if len(locked.queue) != 0 {
		t.Fatal("locked subscriber saw a hidden view")
	}
	<-slow.queue
	if _, open := <-slow.queue; open {
		t.Fatal("unbounded slow reader")
	}
	a.hub.deliver(streamEvent{ID: j.Target, Type: "narration_chunk", Side: "guardian"})
	if len(locked.queue) != 0 {
		t.Fatal("other side leaked")
	}
}

func TestHealthRequiresUsableBudget(t *testing.T) {
	s := testServer(t)
	s.redis = testCache(t)
	s.streams = s.redis
	s.cfg.Model = "mock"
	s.cfg.PlatformKey = "sim"
	s.cfg.PlatformURL = "http://localhost"
	s.cfg.Multipliers = map[string]int64{"mock": multiplierScale}
	for _, limit := range []int64{0, 1 << 50} {
		s.cfg.DailyTokenBudget = limit
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, httptest.NewRequest("GET", "/health", nil))
		if w.Code != 200 || !strings.Contains(w.Body.String(), fmt.Sprintf(`"platform":%t`, limit > 0)) {
			t.Fatal(w.Body.String())
		}
	}
}

func TestHealthReportsRedisDependenciesSeparately(t *testing.T) {
	s := testServer(t)
	live := testCache(t)
	closed := testCache(t)
	_ = closed.Close()
	for _, tc := range []struct {
		limiter, streams *redis.Client
		healthyField     string
		failedField      string
	}{
		{live, closed, "limiter_redis", "stream_redis"},
		{closed, live, "stream_redis", "limiter_redis"},
	} {
		s.redis, s.streams = tc.limiter, tc.streams
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, httptest.NewRequest("GET", "/health", nil))
		wantStatus := 503
		if tc.failedField == "limiter_redis" {
			wantStatus = 200
		}
		if w.Code != wantStatus ||
			!strings.Contains(w.Body.String(), fmt.Sprintf(`"%s":true`, tc.healthyField)) ||
			!strings.Contains(w.Body.String(), fmt.Sprintf(`"%s":false`, tc.failedField)) {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
}
