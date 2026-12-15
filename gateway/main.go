package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"ynfight/gateway/internal/scheduler"
)

type server struct {
	cfg        configuration
	store      store
	redis      *redis.Client
	http       *http.Client
	stats      telemetry
	queue      *scheduler.Queue
	sessionKey []byte
	streams    *redis.Client
	hub        streamHub
}

var errLimited = errors.New("rate_limited")

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, code string) {
	if _, public := w.(publicWriter); public {
		message := map[string]string{"credential_missing": "请输入可用的模型密钥并确认模型配置。", "profile_not_found": "方案不存在。", "invalid_profile": "请选择官方厂商与模型，检查方案名称和密钥。", "insufficient_points": "模型点数不足，请签到或配置自己的模型。", "budget_exhausted": "平台模型今日额度已用完。", "rate_limited": "模型请求较多，请稍后重试。", "upstream_rate_limited": "供应商当前限流，请稍后重试。"}[code]
		if message == "" {
			message = "模型服务暂时无法完成此操作。"
		}
		publicError(w, status, strings.ToUpper(code), message)
		return
	}

	writeJSON(w, status, map[string]any{"error": map[string]any{"message": code, "code": code, "type": "gateway_error"}})
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(value); err != nil || dec.Decode(new(any)) != io.EOF {
		writeError(w, 422, "invalid_request")
		return false
	}
	return true
}

func requestUser(r *http.Request) (int64, error) {
	user, err := strconv.ParseInt(r.Header.Get("X-LLM-User"), 10, 64)
	if err != nil || user < 1 {
		return 0, errIdentity
	}
	return user, nil
}

func profileParams(w http.ResponseWriter, r *http.Request) (int64, int64, bool) {
	user, userErr := requestUser(r)
	id, idErr := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if userErr != nil || idErr != nil || id < 1 {
		writeError(w, 400, "invalid_request")
		return 0, 0, false
	}
	return user, id, true
}

func (s *server) authenticated(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.Token)) != 1 {
			writeError(w, 401, "unauthorized")
			return
		}
		next(w, r)
	}
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var limiterOK, streamOK, dbOK bool
		var checks sync.WaitGroup
		checks.Go(func() { limiterOK = s.redis.Ping(ctx).Err() == nil })
		checks.Go(func() { streamOK = s.streams.Ping(ctx).Err() == nil })
		checks.Go(func() {
			err := s.store.db.QueryRow(ctx, "SELECT requests FROM llm_gateway.model_minute_limits LIMIT 0").Scan(new(int))
			dbOK = err == nil || errors.Is(err, pgx.ErrNoRows)
		})
		checks.Wait()
		status := map[string]bool{
			"ok": false, "platform": false, "decisions": false,
			"limiter_redis": limiterOK, "stream_redis": streamOK, "db": dbOK,
			"platform_configured": false, "decisions_configured": false,
		}
		if !dbOK || !streamOK {
			writeJSON(w, 503, status)
			return
		}
		used, _, _, err := budgetTotals(ctx, s.store.db, s.store.day())
		global := err == nil && used < s.cfg.DailyTokenBudget
		available := func(model string) bool {
			multiplier, configured := s.cfg.Multipliers[model]
			return model != "" && configured && (multiplier == 0 || global)
		}
		_, platformConfigured := s.cfg.Multipliers[s.cfg.Model]
		_, primaryConfigured := s.cfg.Multipliers[s.cfg.Primary]
		_, challengerConfigured := s.cfg.Multipliers[s.cfg.Challenger]
		status["platform_configured"] = platformConfigured && s.cfg.PlatformKey != "" && s.cfg.PlatformURL != ""
		status["decisions_configured"] = primaryConfigured && (s.cfg.Challenger == "" || challengerConfigured) &&
			s.cfg.DecisionKey != "" && s.cfg.DecisionURL != ""
		status["ok"] = true
		status["platform"] = available(s.cfg.Model) && s.cfg.PlatformKey != "" && s.cfg.PlatformURL != ""
		status["decisions"] = available(s.cfg.Primary) && (s.cfg.Challenger == "" || available(s.cfg.Challenger)) && s.cfg.DecisionKey != "" && s.cfg.DecisionURL != ""
		writeJSON(w, 200, status)
	})
	mux.HandleFunc("GET /metrics", s.authenticated(s.metrics))
	return mux
}

func (s *server) wallet(w http.ResponseWriter, r *http.Request) {
	user, err := requestUser(r)
	if err != nil {
		writeError(w, 400, "invalid_user")
		return
	}
	var body struct {
		Preference string `json:"preference"`
	}
	if r.Method == http.MethodPut {
		if !decode(w, r, &body) {
			return
		}
		if body.Preference != "personal" && body.Preference != "platform" {
			writeError(w, 422, "invalid_preference")
			return
		}
	}
	result, err := s.store.wallet(r.Context(), user, r.Method == http.MethodPost, body.Preference)
	if err != nil {
		writeError(w, 503, "storage_unavailable")
		return
	}
	writeJSON(w, 200, result)
}

func (s *server) history(w http.ResponseWriter, r *http.Request) {
	user, err := requestUser(r)
	if err != nil {
		writeError(w, 400, "invalid_user")
		return
	}
	rows, err := s.store.db.Query(r.Context(), `SELECT a.id,a.points,a.touched_at,
		json_agg(json_build_object('node', t.node,'source',t.source,'provider',t.provider,'model',t.model,
			'input',t.tokens_input,'output',t.tokens_output,'estimated',t.estimated,'accepted',t.accepted,'state',t.state)
			ORDER BY t.created_at)
		FROM (SELECT id,points,touched_at FROM llm_gateway.actions WHERE user_id=$1 AND finished
			ORDER BY touched_at DESC LIMIT 20) a JOIN llm_gateway.attempts t ON t.action_id=a.id
		GROUP BY a.id,a.points,a.touched_at ORDER BY a.touched_at DESC`, user)
	if err != nil {
		writeError(w, 503, "storage_unavailable")
		return
	}
	defer rows.Close()
	type item struct {
		ID       string          `json:"id"`
		Points   int64           `json:"points"`
		Date     time.Time       `json:"date"`
		Attempts json.RawMessage `json:"attempts"`
	}
	result := []item{}
	for rows.Next() {
		var a item
		if err := rows.Scan(&a.ID, &a.Points, &a.Date, &a.Attempts); err != nil {
			writeError(w, 503, "storage_unavailable")
			return
		}
		result = append(result, a)
	}
	if rows.Err() != nil {
		writeError(w, 503, "storage_unavailable")
		return
	}
	writeJSON(w, 200, result)
}

func run(ctx context.Context) error {
	switch env("JWT_ALGORITHM", "HS256") {
	case "HS256", "HS384", "HS512":
	default:
		return errors.New("JWT_ALGORITHM must be HS256, HS384, or HS512")
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	db, err := pgxpool.New(ctx, cfg.DB)
	if err != nil {
		return errors.New("invalid gateway database configuration")
	}
	defer db.Close()
	opts, err := redis.ParseURL(cfg.Redis)
	if err != nil {
		return errors.New("invalid limiter Redis configuration")
	}
	opts.ContextTimeoutEnabled = true
	cache := redis.NewClient(opts)
	defer cache.Close()
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = idleTimeout
	transport.MaxIdleConns = 256
	transport.MaxIdleConnsPerHost = 128
	defer transport.CloseIdleConnections()
	s := &server{cfg: cfg, queue: scheduler.New(cfg.Inflight, cfg.UserInflight), store: store{db: db, cfg: cfg}, redis: cache,
		http: &http.Client{Transport: transport, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
	s.sessionKey = []byte(os.Getenv("SECRET_KEY"))
	if len(s.sessionKey) == 0 {
		return errors.New("SECRET_KEY is required")
	}
	streams, err := redis.ParseURL(env("REDIS_URL", "redis://127.0.0.1:6380/0"))
	if err != nil {
		return err
	}
	streams.ContextTimeoutEnabled = true
	s.streams = redis.NewClient(streams)
	defer s.streams.Close()
	runtime, cancel := context.WithCancel(ctx)
	defer cancel()
	var workers sync.WaitGroup
	workers.Go(func() { s.runJobs(runtime) })
	workers.Go(func() { s.maintenance(runtime) })
	workers.Go(func() { s.listenStreams(runtime) })
	internal := &http.Server{Addr: cfg.Listen, Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	public := &http.Server{Addr: env("AI_PUBLIC_LISTEN", ":8111"), Handler: s.publicAPI(), BaseContext: func(net.Listener) context.Context { return runtime }, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	exits := make(chan error, 2)
	for _, srv := range []*http.Server{public, internal} {
		go func() { exits <- srv.ListenAndServe() }()
	}
	select {
	case err = <-exits:
	case <-ctx.Done():
	}
	cancel()
	shutdown, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	for _, srv := range []*http.Server{public, internal} {
		if srv.Shutdown(shutdown) != nil {
			_ = srv.Close()
		}
	}
	workers.Wait()
	return err
}
func (s *server) maintenance(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for n := 0; ; n++ {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if n%60 == 0 {
			if err := s.store.recover(ctx); err != nil {
				slog.Warn("recovery failed", "error", err)
			}
			_, err := s.store.db.Exec(ctx, `UPDATE llm_gateway.attempts t SET result=NULL FROM llm_gateway.actions a WHERE a.id=t.action_id AND a.finished AND a.touched_at<now()-interval '24 hours' AND t.result IS NOT NULL`)
			if err != nil {
				slog.Warn("result expiry failed", "error", err)
			}
		}
	}
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx); err != nil {
		slog.Error("gateway stopped", "error", err)
		os.Exit(1)
	}
}
