package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/redis/go-redis/v9"
)

type localAccount struct{ sdkAccount }

func (a localAccount) GetConfigForProvider(id schemas.ModelProvider) (*schemas.ProviderConfig, error) {
	cfg, err := a.sdkAccount.GetConfigForProvider(id)
	if err == nil {
		cfg.NetworkConfig.AllowPrivateNetwork = true
	}
	return cfg, err
}

func TestSDKIsolatesKeysPreservesUsageAndDoesNotRetry(t *testing.T) {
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
	a := sdkAccount{urls: map[schemas.ModelProvider]string{sdkProvider("test"): upstream.URL + "/v1"}, workers: 8}
	client, err := bifrost.Init(t.Context(), schemas.BifrostConfig{Account: localAccount{a}, DropExcessRequests: true})
	if err != nil {
		t.Fatal(err)
	}
	sdk := adapter{client: client, account: a}
	defer sdk.close()
	request := []byte(`{"model":"test-model","messages":[{"role":"user","content":"probe"}]}`)
	probe := func(key string, stream bool, frame func([]byte) error) ([]byte, error) {
		return sdk.chat(t.Context(), route{Source: "personal", Provider: "test", Model: "test-model",
			URL: upstream.URL + "/v1", Key: key}, request, stream, frame)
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
		t.Fatal("unexpected SDK request path")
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
		Location: time.UTC, Budgets: map[string]int64{"global": 1_000_000},
	}}
	var group sync.WaitGroup
	for range 5 {
		group.Go(func() {
			balance, err := s.wallet(t.Context(), user, true, "")
			if err != nil || balance.Points != 100 {
				t.Errorf("check-in not idempotent: %+v %v", balance, err)
			}
		})
	}
	group.Wait()
	r := route{Source: "platform", Rate: tariff{Input: 1_000_000, Output: 1_000_000}, Bucket: "global", Billable: true}
	for i := range 3 {
		c := call{User: user, Action: id, Node: "guess_pair", Step: fmt.Sprintf("pair:%d", i)}
		if err := s.reserve(t.Context(), c, r, 1000); err != nil {
			t.Fatal(err)
		}
		if err := s.reserve(t.Context(), c, r, 1000); !errors.Is(err, errDuplicate) {
			t.Fatalf("duplicate reserve: %v", err)
		}
		if err := s.complete(t.Context(), c, r, usage{Input: 250, Output: 150, Known: true}, usage{}, i < 2, false); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		points, err := s.settle(t.Context(), settlement{Action: id, User: user, Finish: true, Accepted: []acceptedAttempt{
			{Node: "guess_pair", Step: "pair:0"}, {Node: "guess_pair", Step: "pair:1"},
		}})
		if err != nil || points != 1 {
			t.Fatalf("whole action should charge exactly one point: %d %v", points, err)
		}
	}
	w, err := s.wallet(context.Background(), user, false, "")
	if err != nil || w.Available != 99 || w.Points != 99 {
		t.Fatalf("balance after settlement: %+v %v", w, err)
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
	s := server{store: store{db: db, cfg: configuration{Location: time.UTC, Budgets: map[string]int64{"global": 100_000}}}}
	c := call{Action: fmt.Sprintf("retry-test:%d", time.Now().UnixNano()), Node: "test", Step: "test", Kind: "tutorial"}
	r := route{Source: "platform", Bucket: "global", Rate: tariff{Input: 1_000_000, Output: 1_000_000}}
	if err := s.store.reserve(t.Context(), c, r, 100); err != nil {
		t.Fatal(err)
	}
	lock, err := db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(t.Context())
	if _, err := lock.Exec(t.Context(), "SELECT 1 FROM llm_gateway.budgets WHERE bucket='global' FOR UPDATE"); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		result <- s.recordAttempt(c, r, usage{Input: 12, Output: 8, Known: true}, usage{}, true, false)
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
	if err := db.QueryRow(t.Context(), "SELECT state, charged FROM llm_gateway.attempts WHERE action_id=$1", c.Action).Scan(&state, &charge); err != nil || state != "succeeded" || charge != 20 {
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

func TestOfficialProfileOwnershipAndFallbackPolicy(t *testing.T) {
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
		Rates: map[string]tariff{"deepseek-flash": {Input: 1, Output: 1}},
	}
	s := server{cfg: cfg, store: store{db: db, cfg: cfg}}
	handler := s.handler()
	do := func(method, path, payload string, user int64) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, bytes.NewBufferString(payload))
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
	if err := json.Unmarshal(p.Body.Bytes(), &saved); err != nil || !saved.Active || !saved.HasKey {
		t.Fatalf("first created profile: %+v %v", saved, err)
	}
	path := fmt.Sprintf("/internal/profiles/%d", saved.ID)
	if other := do("POST", path+"/activate", "", user+1); other.Code != 404 {
		t.Fatalf("foreign profile activation: %d", other.Code)
	}
	if invalid := do("PUT", path, `{"provider":"moonshot","model":"kimi-k2.6"}`, user); invalid.Code != 422 {
		t.Fatalf("switching official origins must require a fresh key: %d", invalid.Code)
	}
	c := call{User: user, Node: "understanding"}
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "personal" || r.Key != "fixture-personal" {
		t.Fatalf("personal route selection: %s %v", r.Source, err)
	}
	c.Number = 1
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "platform" {
		t.Fatalf("personal to platform fallback: %s %v", r.Source, err)
	}
	if _, err := s.store.wallet(t.Context(), user, false, "platform"); err != nil {
		t.Fatal(err)
	}
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "personal" {
		t.Fatalf("platform to personal fallback: %s %v", r.Source, err)
	}
	c.Node, c.Number = "guess_pair", 0
	if r, err := s.route(t.Context(), c, false, ""); err != nil || r.Source != "platform" {
		t.Fatalf("hidden input requires platform route: %s %v", r.Source, err)
	}
	c.Number = 1
	if _, err := s.route(t.Context(), c, false, ""); !errors.Is(err, errMissingCredential) {
		t.Fatalf("no personal fallback for hidden input: %v", err)
	}
}

func TestSDKCancellationReleasesUpstreamStream(t *testing.T) {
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
	a := sdkAccount{urls: map[schemas.ModelProvider]string{sdkProvider("test"): upstream.URL + "/v1"}, workers: 2}
	sdk, err := bifrost.Init(t.Context(), schemas.BifrostConfig{Account: localAccount{a}})
	if err != nil {
		t.Fatal(err)
	}
	defer sdk.Shutdown()
	client := adapter{client: sdk, account: a}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r := route{Source: "personal", Provider: "test", Model: "test-model", URL: upstream.URL + "/v1", Key: "test-key"}
	payload := []byte(`{"model":"test-model","stream":true,"messages":[{"role":"user","content":"probe"}]}`)
	_, err = client.chat(ctx, r, payload, true, func([]byte) error {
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
		t.Skip("set LLM_LOAD_DURATION with isolated PostgreSQL and Redis URLs")
	}
	db, err := pgxpool.New(t.Context(), os.Getenv("LLM_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	options, err := redis.ParseURL(os.Getenv("LLM_TEST_REDIS_URL"))
	if err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(options)
	defer cache.Close()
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
		PlatformURL: upstream.URL + "/v1", PlatformKey: "simulator-key", Model: "test-model",
		Rates:   map[string]tariff{"test-model": {Input: 1_000_000, Output: 1_000_000}},
		Budgets: map[string]int64{"global": 1 << 48, "tutorial": 1 << 48},
		RPM:     3300, AccountRPM: 3300, AccountTPM: 10_000_000, Inflight: 1700, UserInflight: 8, UserRPM: 60,
	}
	var services []*httptest.Server
	for range 2 {
		a := sdkAccount{urls: map[schemas.ModelProvider]string{sdkProvider("platform"): cfg.PlatformURL}, workers: cfg.Inflight}
		sdk, err := bifrost.Init(t.Context(), schemas.BifrostConfig{Account: localAccount{a}, DropExcessRequests: true})
		if err != nil {
			t.Fatal(err)
		}
		defer sdk.Shutdown()
		gateway := server{cfg: cfg, store: store{db: db, cfg: cfg}, redis: cache, sdk: &adapter{client: sdk, account: a}}
		raw := httptest.NewServer(gateway.handler())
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
	baseline := start.UnixNano()
	for tick := range ticker.C {
		if tick.Sub(start) >= duration {
			break
		}
		i := sent.Add(1)
		group.Go(func() {
			request, err := http.NewRequest(http.MethodPost, services[i%2].URL+"/v1/chat/completions",
				bytes.NewBufferString(`{"messages":[{"role":"user","content":"ping"}],"max_tokens":32,"stream":true}`))
			if err != nil {
				failed.Add(1)
				return
			}
			action := fmt.Sprintf("load:%d:%d", baseline, i)
			request.Header.Set("Authorization", "Bearer "+cfg.Token)
			request.Header.Set("X-LLM-Action", action)
			request.Header.Set("X-LLM-Kind", "tutorial")
			request.Header.Set("X-LLM-Node", "scenario_narration_global")
			request.Header.Set("X-LLM-Step", "global")
			request.Header.Set("X-LLM-Attempt", "0")
			response, err := client.Do(request)
			if err != nil {
				failed.Add(1)
				return
			}
			body, err := io.ReadAll(response.Body)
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
	if failed.Load() > max(1, sent.Load()/100) || (duration >= time.Minute && peak.Load() < 1450) ||
		float64(sent.Load())/duration.Seconds() < 48 {
		t.Fatal("streaming throughput, error rate or in-flight target not reached")
	}
}
