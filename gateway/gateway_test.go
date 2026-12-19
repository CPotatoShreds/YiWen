package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"os"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"ynfight/gateway/internal/scheduler"
)

func TestProviderIsolatesKeysAndPreservesUsage(t *testing.T) {
	var rejected atomic.Int64
	var malformed atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			malformed.Add(1)
			w.WriteHeader(404)
			return
		}
		key := r.Header.Get("Authorization")
		switch key {
		case "Bearer rejected":
			rejected.Add(1)
			w.WriteHeader(429)
			fmt.Fprint(w, `{"error":{"message":"busy","type":"rate_limit_error"}}`)
		case "Bearer streaming":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"id\":\"stream\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":null}]}\n\n")
			fmt.Fprint(w, "data: {\"id\":\"stream\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n")
			fmt.Fprint(w, "data: {\"id\":\"stream\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":2,\"total_tokens\":6}}\n\ndata: [DONE]\n\n")
		default:
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"id":"probe","object":"chat.completion","model":"test-model","choices":[{"index":0,"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, key)
		}
	}))
	defer upstream.Close()
	client := server{http: upstream.Client()}
	request := []byte(`{"model":"test-model","messages":[{"role":"user","content":"probe"}]}`)
	probe := func(key string, stream bool, frame func([]byte) error) ([]byte, error) {
		return client.direct(t.Context(), route{Source: "personal", Provider: "test", Model: "test-model",
			URL: upstream.URL + "/v1", Key: key}, request, false, stream, frame)
	}
	var group sync.WaitGroup
	for i := range 16 {
		group.Go(func() {
			key := fmt.Sprintf("key-%d", i)
			response, err := probe(key, false, nil)
			if err != nil || !bytes.Contains(response, []byte("Bearer "+key+"\"")) {
				t.Errorf("response did not match the request's credential: %s %v", response, err)
			}
		})
	}
	group.Wait()
	if _, err := probe("rejected", false, nil); err == nil || rejected.Load() != 1 {
		t.Fatalf("rejected calls=%d, err=%v", rejected.Load(), err)
	}
	var measured usage
	if _, err := probe("streaming", true, func(frame []byte) error {
		if u, _, _ := wireUsage(frame); u.Known {
			measured = u
		}
		return nil
	}); err != nil || !measured.Known || measured.Input != 4 || measured.Output != 2 {
		t.Fatalf("stream tail usage was lost: %+v, error %v", measured, err)
	}
	if malformed.Load() != 0 {
		t.Fatal("unexpected provider request path")
	}
}

func TestProviderDoesNotReplayPOSTAfterDisconnect(t *testing.T) {
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		if n == 1 {
			fmt.Fprint(w, "{}")
			return
		}
		conn, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		_ = conn.Close()
	}))
	defer upstream.Close()
	s := server{http: upstream.Client()}
	r := route{URL: upstream.URL + "/v1", Key: "test-token"}
	if _, err := s.direct(t.Context(), r, []byte("{}"), false, false, nil); err != nil {
		t.Fatal(err)
	}
	var reused atomic.Bool
	ctx := httptrace.WithClientTrace(t.Context(), &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { reused.Store(info.Reused) },
	})
	if _, err := s.direct(ctx, r, []byte("{}"), false, false, nil); err == nil || calls.Load() != 2 || !reused.Load() {
		t.Fatalf("reused=%t, POST count=%d, err=%v", reused.Load(), calls.Load(), err)
	}
}

func TestTimeoutAfterFinishFrameRemainsIndeterminate(t *testing.T) {
	s := testServer(t)
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"text\"},\"finish_reason\":\"stop\"}]}\n\n")
		_ = http.NewResponseController(w).Flush()
		<-r.Context().Done()
	}))
	defer upstream.Close()
	s.http = upstream.Client()
	s.cfg.PlatformURL, s.cfg.PlatformKey, s.cfg.Model = upstream.URL, "simulator", "model"
	s.cfg.Multipliers = map[string]int64{"model": 0}
	c := call{Action: fmt.Sprintf("timeout:%d", time.Now().UnixNano()), User: 1, Node: "narration"}
	body := map[string]json.RawMessage{
		"stream":     json.RawMessage("true"),
		"messages":   json.RawMessage(`[{"role":"user","content":"hi"}]`),
		"max_tokens": json.RawMessage("32"),
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	_, err := s.execute(ctx, c, body, "", func([]byte) error { cancel(); return nil })
	if !errors.Is(err, errUnknown) {
		t.Fatalf("timeout after a finish frame: %v", err)
	}
	_, err = s.execute(t.Context(), c, body, "", nil)
	if !errors.Is(err, errUnknown) || calls.Load() != 1 {
		t.Fatalf("recovered timeout: calls=%d, err=%v", calls.Load(), err)
	}
}

func TestPointsForUnits(t *testing.T) {
	for _, tc := range []struct{ tokens, multiplier, points int64 }{{1000, 0, 0}, {1000, 1000, 1}, {1001, 1000, 2}, {2000, 500, 1}, {2001, 500, 2}, {1000, 1500, 2}} {
		if got := pointsForUnits(tc.tokens * tc.multiplier); got != tc.points {
			t.Errorf("%d tokens should cost %d points, got %d", tc.tokens, tc.points, got)
		}
	}
}

func TestLedgerConcurrentCheckInAndSettlement(t *testing.T) {
	dsn := os.Getenv("LLM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated migrated PostgreSQL database")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user := time.Now().UnixNano()
	id := fmt.Sprintf("guess:test:%d", user)
	s := store{db: db, cfg: configuration{
		Location: time.UTC, DailyTokenBudget: 1_000_000,
	}}
	var group sync.WaitGroup
	for range 5 {
		group.Go(func() {
			balance, err := s.wallet(t.Context(), user, true)
			if err != nil || balance.Points != 30 {
				t.Errorf("check-in not idempotent: %+v %v", balance, err)
			}
		})
	}
	group.Wait()
	r := route{Source: "platform", Multiplier: multiplierScale / 2}
	upper := usage{Input: 4_000, Output: 2_000}
	if err := s.reserve(t.Context(), call{User: user, Action: id, Node: "guess_pair", Step: "over-limit"}, r, usage{Input: 60_001}); !errors.Is(err, errNoPoints) {
		t.Fatalf("reserve above balance: %v", err)
	}
	for i := range 3 {
		c := call{User: user, Action: id, Node: "guess_pair", Step: fmt.Sprintf("pair:%d", i)}
		if err := s.reserve(t.Context(), c, r, upper); err != nil {
			t.Fatal(err)
		}
		if err := s.reserve(t.Context(), c, r, upper); !errors.Is(err, errRunning) {
			t.Fatalf("duplicate reserve: %v", err)
		}
		if err := s.complete(t.Context(), c, usage{Input: 3_500, Output: 1_000, Known: true}, usage{}, i < 2, false); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		points, err := s.settle(t.Context(), settlement{Action: id, User: user, Finish: true, Accepted: []acceptedAttempt{
			{Node: "guess_pair", Step: "pair:0"}, {Node: "guess_pair", Step: "pair:1"},
		}})
		if err != nil || points != 5 {
			t.Fatalf("9,000 accepted tokens at 0.5 should cost five points: %d %v", points, err)
		}
	}
	w, err := s.wallet(context.Background(), user, false)
	if err != nil || w.Available != 25 || w.Points != 25 {
		t.Fatalf("balance after settlement: %+v %v", w, err)
	}
	used := func() int64 {
		t.Helper()
		consumed, reserved, _, err := budgetTotals(t.Context(), db, s.day())
		if err != nil {
			t.Fatal(err)
		}
		return consumed + reserved
	}
	s.cfg.DailyTokenBudget = used() + 101
	decision := call{Action: id + ":decision", Node: "scenario_jev_decision", Step: "primary", User: user}
	fallback := call{Action: id + ":fallback", Node: "scenario_liquid_decision", Step: "challenger", User: user}
	if err := s.reserve(t.Context(), decision, r, usage{Input: 120}); err != nil {
		t.Fatal(err)
	}
	if err := s.reserve(t.Context(), fallback, r, usage{Input: 22}); !errors.Is(err, errBudgetPending) {
		t.Fatalf("reservation should only pause new actions: %v", err)
	}
	if err := s.complete(t.Context(), decision, usage{Input: 101, Known: true}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	if err := s.reserve(t.Context(), fallback, r, usage{Input: 80}); !errors.Is(err, errBudget) {
		t.Fatalf("confirmed exhaustion must stop new paid actions: %v", err)
	}
	continuation := decision
	continuation.Step = "continuation"
	if err := s.reserve(t.Context(), continuation, r, usage{Input: 80}); err != nil {
		t.Fatalf("started action should continue: %v", err)
	}
	if err := s.complete(t.Context(), continuation, usage{}, usage{Input: 8}, true, false); err != nil {
		t.Fatal(err)
	}
	if used() != s.cfg.DailyTokenBudget+80 {
		t.Fatal("missing usage must consume the full shared reservation")
	}
	if _, err := s.settle(t.Context(), settlement{Action: decision.Action, User: user, Finish: true, Waive: true}); err != nil {
		t.Fatal(err)
	}
	free := route{Source: "platform"}
	if err := s.reserve(t.Context(), fallback, free, usage{Input: 80}); err != nil {
		t.Fatalf("zero-rate model should bypass the gate: %v", err)
	}
	if err := s.complete(t.Context(), fallback, usage{}, usage{Input: 8}, true, false); err != nil {
		t.Fatal(err)
	}
	if w, err := s.wallet(t.Context(), user, false); err != nil || w.Available != 25 || w.Points != 25 {
		t.Fatalf("decisions must not hold or spend user points: %+v %v", w, err)
	}
	personal := call{Action: id + ":personal", Node: "understanding", User: user}
	if err := s.reserve(t.Context(), personal, route{Source: "personal"}, usage{Input: 80}); err != nil {
		t.Fatalf("shared budget must not block personal calls: %v", err)
	}
	if err := s.complete(t.Context(), personal, usage{Input: 80, Known: true}, usage{}, true, false); err != nil {
		t.Fatal(err)
	}
	if used() != s.cfg.DailyTokenBudget+80 {
		t.Fatal("zero-rate or personal calls changed shared usage")
	}
	for _, tc := range []struct{ before, after int64 }{{285, 300}, {300, 300}, {99_999, 99_999}} {
		if _, err := db.Exec(t.Context(), "UPDATE llm_gateway.wallets SET points=$2,checkin_day=NULL WHERE user_id=$1", user, tc.before); err != nil {
			t.Fatal(err)
		}
		if w, err := s.wallet(t.Context(), user, true); err != nil || w.Points != tc.after {
			t.Fatalf("check-in from %d: %+v %v", tc.before, w, err)
		}
	}
}

func TestCompletionSurvivesABudgetRowTimeout(t *testing.T) {
	dsn := os.Getenv("LLM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated migrated PostgreSQL database")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := server{store: store{db: db, cfg: configuration{Location: time.UTC, DailyTokenBudget: 1 << 50}}}
	c := call{Action: fmt.Sprintf("retry-test:%d", time.Now().UnixNano()), Node: "test", Step: "test", User: time.Now().UnixNano()}
	r := route{Source: "platform", Multiplier: multiplierScale}
	if _, err := s.store.wallet(t.Context(), c.User, true); err != nil {
		t.Fatal(err)
	}
	if err := s.store.reserve(t.Context(), c, r, usage{Input: 100}); err != nil {
		t.Fatal(err)
	}
	lock, err := db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(t.Context())
	if _, err := lock.Exec(t.Context(), "SELECT 1 FROM llm_gateway.budgets WHERE bucket=$1 FOR UPDATE", budgetBucket(c.Action)); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		result <- s.recordAttempt(c, usage{Input: 12, Output: 8, Known: true}, usage{}, true, false)
	}()
	deadline := time.Now().Add(12 * time.Second)
	for s.stats.recordRetries.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if err := lock.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil || s.stats.recordRetries.Load() != 1 {
		t.Fatalf("usage retry: %v, count=%d", err, s.stats.recordRetries.Load())
	}
	var state string
	var charge int64
	if err := db.QueryRow(t.Context(), "SELECT state, tokens_input+tokens_output FROM llm_gateway.attempts WHERE action_id=$1", c.Action).Scan(&state, &charge); err != nil || state != "succeeded" || charge != 20 {
		t.Fatalf("recorded result: %s %d %v", state, charge, err)
	}
}

func TestMissingUsageCountsGeneratedContentOnly(t *testing.T) {
	raw := []byte(`{"id":"chatcmpl_fixture","model":"fixture","choices":[{"delta":{"content":"正文","tool_calls":[{"function":{"name":"inspect","arguments":"{}"}}]},"finish_reason":"stop"}]}`)
	usage, finished, size := wireUsage(raw)
	if usage.Known || !finished || size != len("正文{}") {
		t.Fatalf("decoded frame: %v %v %d", usage, finished, size)
	}
}

func TestOfficialProviderRequestParameters(t *testing.T) {
	for _, tc := range []struct {
		provider string
		model    string
		want     map[string]string
	}{
		{"openai", "gpt-4.1-mini", map[string]string{"store": "false", "max_completion_tokens": "128", "max_tokens": ""}},
		{"deepseek", "deepseek-flash", map[string]string{"thinking": `{"type":"disabled"}`}},
		{"moonshot", "kimi-k2.6", map[string]string{"thinking": `{"type":"disabled"}`, "temperature": ""}},
		{"dashscope", "qwen-plus", map[string]string{"enable_thinking": "false"}},
		{"glm", "glm-4.7", map[string]string{"tool_choice": `"auto"`}},
		{"minimax", "MiniMax-M3", map[string]string{"tool_choice": `"auto"`, "reasoning_split": "true", "max_completion_tokens": "128"}},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			if _, _, ok := lookupModel(tc.provider, tc.model); !ok {
				t.Fatalf("model %q missing from presets", tc.model)
			}
			body := map[string]json.RawMessage{
				"max_tokens": json.RawMessage("128"), "temperature": json.RawMessage("0"),
				"tools":       json.RawMessage(`[{"type":"function","function":{"name":"example"}}]`),
				"tool_choice": json.RawMessage(`{"type":"function","function":{"name":"example"}}`),
			}
			_, limit, err := normalizedRequest(body, route{Provider: tc.provider, Model: tc.model}, false, true)
			if err != nil || limit != 128 {
				t.Fatalf("normalization: limit=%d error=%v", limit, err)
			}
			for key, want := range tc.want {
				if got := string(body[key]); got != want {
					t.Errorf("%s = %q, want %q", key, got, want)
				}
			}
		})
	}
}

func TestOfficialProfileOwnershipAndPlatformRoute(t *testing.T) {
	dsn := os.Getenv("LLM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated migrated PostgreSQL database")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user := time.Now().UnixNano()
	cfg := configuration{
		Token: "test-gateway-service-credential", Location: time.UTC, EncryptionKey: make([]byte, 32),
		PlatformURL: "https://api.deepseek.com", PlatformKey: "fixture-platform", Model: "deepseek-flash",
		Multipliers: map[string]int64{"deepseek-flash": multiplierScale},
	}
	s := server{cfg: cfg, store: store{db: db, cfg: cfg}}
	handler := http.NewServeMux()
	handler.HandleFunc("POST /internal/profiles", s.profiles)
	handler.HandleFunc("PUT /internal/profiles/{id}", s.profileByID)
	handler.HandleFunc("POST /internal/profiles/{id}/activate", s.profileByID)
	handler.HandleFunc("PUT /internal/selection", s.selection)
	do := func(method, path, payload string, user int64) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, bytes.NewBufferString(payload))
		request.Host, request.RemoteAddr = "localhost", "127.0.0.1:10000"
		request.Header.Set("Authorization", "Bearer "+cfg.Token)
		request.Header.Set("X-LLM-User", fmt.Sprint(user))
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	p := do("POST", "/internal/profiles", `{"label":"fixture","provider":"deepseek","model":"deepseek-flash","api_key":"fixture-personal"}`, user)
	if p.Code != 201 || bytes.Contains(p.Body.Bytes(), []byte("fixture-personal")) {
		t.Fatalf("profile create: %d %s", p.Code, p.Body)
	}
	var saved profile
	if err := json.Unmarshal(p.Body.Bytes(), &saved); err != nil || saved.Active {
		t.Fatalf("new profile must not switch the active source: %+v %v", saved, err)
	}
	path := fmt.Sprintf("/internal/profiles/%d", saved.ID)
	if other := do("POST", path+"/activate", "", user+1); other.Code != 404 {
		t.Fatalf("foreign profile activation: %d", other.Code)
	}
	if invalid := do("PUT", path, `{"provider":"moonshot","model":"kimi-k2.6"}`, user); invalid.Code != 422 {
		t.Fatalf("switching official origins must require a fresh key: %d", invalid.Code)
	}
	c := call{User: user, Node: "understanding"}
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "platform" || r.Key != "fixture-platform" {
		t.Fatalf("default route must be platform: %s %v", r.Source, err)
	}
	if activated := do("POST", path+"/activate", "", user); activated.Code != 200 {
		t.Fatalf("activate profile: %d %s", activated.Code, activated.Body)
	}
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "personal" || r.Key != "fixture-personal" || r.Provider != "deepseek" || r.Multiplier != 0 {
		t.Fatalf("active personal route: %+v %v", r, err)
	}
	c.Number = 1
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "personal" || r.Key != "fixture-personal" {
		t.Fatalf("business retry number uses the same selected source: %+v %v", r, err)
	}
	if switched := do("PUT", "/internal/selection", `{"profile_id":null}`, user); switched.Code != 200 {
		t.Fatalf("select platform default: %d %s", switched.Code, switched.Body)
	}
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "platform" || r.Key != "fixture-platform" {
		t.Fatalf("selection must return to platform: %+v %v", r, err)
	}
	if foreign := do("PUT", "/internal/selection", fmt.Sprintf(`{"profile_id":%d}`, saved.ID), user+1); foreign.Code != 404 {
		t.Fatalf("foreign selection: %d", foreign.Code)
	}
}

func TestProviderCancellationReleasesUpstreamStream(t *testing.T) {
	released := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"id\":\"stream\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":null}]}\n\n")
		_ = http.NewResponseController(w).Flush()
		select {
		case <-r.Context().Done():
			close(released)
		case <-time.After(5 * time.Second):
		}
	}))
	defer upstream.Close()
	client := server{http: upstream.Client()}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r := route{Source: "personal", Provider: "test", Model: "test-model", URL: upstream.URL + "/v1", Key: "test-key"}
	payload := []byte(`{"model":"test-model","stream":true,"messages":[{"role":"user","content":"probe"}]}`)
	_, err := client.direct(ctx, r, payload, false, true, func([]byte) error {
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	select {
	case <-released:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream connection was not released")
	}
}

func TestGatewaySustainedStreamingLoad(t *testing.T) {
	duration, err := time.ParseDuration(os.Getenv("LLM_LOAD_DURATION"))
	if err != nil || duration <= 0 {
		t.Skip("set LLM_LOAD_DURATION with an isolated PostgreSQL URL")
	}
	db, err := pgxpool.New(t.Context(), os.Getenv("LLM_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var concurrent, peak atomic.Int64
	fixedDelay := 30 * time.Second
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		in := concurrent.Add(1)
		defer concurrent.Add(-1)
		for before := peak.Load(); in > before && !peak.CompareAndSwap(before, in); before = peak.Load() {
		}
		w.Header().Set("Content-Type", "text/event-stream")
		controller := http.NewResponseController(w)
		fmt.Fprint(w, "data: {\"id\":\"load\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"first\"},\"finish_reason\":null}]}\n\n")
		_ = controller.Flush()
		timer := time.NewTimer(fixedDelay)
		defer timer.Stop()
		select {
		case <-r.Context().Done():
			return
		case <-timer.C:
			fmt.Fprint(w, "data: {\"id\":\"load\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"last\"},\"finish_reason\":\"stop\"}]}\n\n")
			fmt.Fprint(w, "data: {\"id\":\"load\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n")
		}
	}))
	defer upstream.Close()
	cfg := configuration{
		Token: "test-gateway-service-credential", Location: time.UTC,
		PlatformURL: upstream.URL + "/v1", PlatformKey: "simulator-key", Model: "test-model", EncryptionKey: bytes.Repeat([]byte{1}, 32),
		Multipliers: map[string]int64{"test-model": multiplierScale}, DailyTokenBudget: 1 << 48,
		RPM: 3300, AccountRPM: 3300, AccountTPM: 10_000_000, Inflight: 1700, UserInflight: 8, UserRPM: 60,
	}
	const tenants = 1_000
	firstUser := time.Now().UnixNano()
	if _, err := db.Exec(t.Context(), `INSERT INTO llm_gateway.wallets (user_id, points)
		SELECT $1::bigint+i, 100000 FROM generate_series(0, $2::int-1) i`, firstUser, tenants); err != nil {
		t.Fatal(err)
	}
	var services []*httptest.Server
	for range 2 {
		gateway := server{cfg: cfg, queue: scheduler.New(cfg.Inflight, cfg.UserInflight), store: store{db: db, cfg: cfg}, http: upstream.Client()}
		raw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			user, err := strconv.ParseInt(r.Header.Get("X-LLM-User"), 10, 64)
			if err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			c := call{Action: r.Header.Get("X-LLM-Action"), Node: "scenario_narration_global", Step: "global", User: user}
			var body map[string]json.RawMessage
			if !decode(w, r, &body) {
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, err = gateway.execute(r.Context(), c, body, "", func(data []byte) error {
				if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
					return err
				}
				return http.NewResponseController(w).Flush()
			})
			if err == nil {
				fmt.Fprint(w, "data: [DONE]\n\n")
			}
		}))
		defer raw.Close()
		services = append(services, raw)
	}
	client := &http.Client{Timeout: hardTimeout + time.Second}
	defer client.CloseIdleConnections()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	start := time.Now()
	var failed, sent atomic.Int64
	var group sync.WaitGroup
	var latencyMu sync.Mutex
	var firstFrames []time.Duration
	baseline := start.UnixNano()
	for tick := range ticker.C {
		if tick.Sub(start) >= duration {
			break
		}
		i := sent.Add(1)
		group.Go(func() {
			started := time.Now()
			request, err := http.NewRequest(http.MethodPost, services[i%2].URL+"/v1/chat/completions",
				bytes.NewBufferString(`{"messages":[{"role":"user","content":"ping"}],"max_tokens":32,"stream":true}`))
			if err != nil {
				failed.Add(1)
				return
			}
			action := fmt.Sprintf("load:%d:%d", baseline, i)
			request.Header.Set("Authorization", "Bearer "+cfg.Token)
			request.Header.Set("X-LLM-Action", action)
			request.Header.Set("X-LLM-User", strconv.FormatInt(firstUser+i%tenants, 10))
			request.Header.Set("X-LLM-Node", "scenario_narration_global")
			request.Header.Set("X-LLM-Step", "global")
			request.Header.Set("X-LLM-Attempt", "0")
			response, err := client.Do(request)
			if err != nil {
				failed.Add(1)
				return
			}
			reader := bufio.NewReader(response.Body)
			_, firstErr := reader.ReadString('\n')
			if firstErr == nil {
				latencyMu.Lock()
				firstFrames = append(firstFrames, time.Since(started))
				latencyMu.Unlock()
			}
			body, err := io.ReadAll(reader)
			_ = response.Body.Close()
			if err != nil || response.StatusCode != 200 || !bytes.Contains(body, []byte("[DONE]")) {
				if failed.Add(1) <= 3 {
					t.Logf("stream %d failed: HTTP %d %s %v", i, response.StatusCode, body, err)
				}
			}
		})
	}
	group.Wait()
	t.Logf("duration=%s sent=%d failed=%d peak_inflight=%d", duration, sent.Load(), failed.Load(), peak.Load())
	if len(firstFrames) > 0 {
		slices.Sort(firstFrames)
		t.Logf("first_frame_p95=%s", firstFrames[(len(firstFrames)*95+99)/100-1])
	}
	if failed.Load() > max(1, sent.Load()/100) || (duration >= time.Minute && peak.Load() < 1450) ||
		float64(sent.Load())/duration.Seconds() < 48 {
		t.Fatal("streaming throughput, error rate or in-flight target not reached")
	}
}
