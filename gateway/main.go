package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type server struct {
	cfg   configuration
	store store
	redis *redis.Client
	http  *http.Client
	sdk   *adapter
	stats telemetry
}

var errLimited = errors.New("rate_limited")
var identifier = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,160}$`)

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, code string) {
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
		if err := s.store.db.QueryRow(ctx, "SELECT 1 FROM llm_gateway.wallets LIMIT 0").Scan(new(int)); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 503, "storage_unavailable")
			return
		}
		if s.redis.Ping(ctx).Err() != nil {
			writeError(w, 503, "limiter_unavailable")
			return
		}
		writeJSON(w, 200, map[string]bool{
			"ok":        true,
			"platform":  s.cfg.Model != "" && s.cfg.PlatformKey != "" && s.cfg.PlatformURL != "",
			"decisions": s.cfg.DecisionKey != "" && s.cfg.Primary != "" && s.cfg.Challenger != "",
		})
	})
	mux.HandleFunc("GET /internal/providers", s.authenticated(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, providers)
	}))
	mux.HandleFunc("GET /metrics", s.authenticated(s.metrics))
	mux.HandleFunc("GET /internal/profiles", s.authenticated(s.profiles))
	mux.HandleFunc("POST /internal/profiles", s.authenticated(s.profiles))
	mux.HandleFunc("PUT /internal/profiles/{id}", s.authenticated(s.profileByID))
	mux.HandleFunc("DELETE /internal/profiles/{id}", s.authenticated(s.profileByID))
	mux.HandleFunc("POST /internal/profiles/{id}/activate", s.authenticated(s.profileByID))
	mux.HandleFunc("POST /internal/profiles/{id}/test", s.authenticated(s.testProfile))
	mux.HandleFunc("GET /internal/wallet", s.authenticated(s.wallet))
	mux.HandleFunc("PUT /internal/preference", s.authenticated(s.wallet))
	mux.HandleFunc("POST /internal/check-in", s.authenticated(s.wallet))
	mux.HandleFunc("GET /internal/usage", s.authenticated(s.history))
	mux.HandleFunc("DELETE /internal/account", s.authenticated(s.deleteAccount))
	mux.HandleFunc("POST /internal/settle", s.authenticated(s.settle))
	mux.HandleFunc("POST /v1/chat/completions", s.authenticated(s.invoke))
	mux.HandleFunc("POST /v1/decisions", s.authenticated(s.invoke))
	return mux
}

func (s *server) deleteAccount(w http.ResponseWriter, r *http.Request) {
	user, err := requestUser(r)
	if err != nil {
		writeError(w, 400, "invalid_user")
		return
	}
	err = pgx.BeginFunc(r.Context(), s.store.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(), "UPDATE llm_gateway.wallets SET active_profile=NULL WHERE user_id=$1", user); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), "DELETE FROM llm_gateway.profiles WHERE user_id=$1", user)
		return err
	})
	if err != nil {
		writeError(w, 503, "storage_unavailable")
		return
	}
	w.WriteHeader(204)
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

func (s *server) settle(w http.ResponseWriter, r *http.Request) {
	var request settlement
	if !decode(w, r, &request) {
		return
	}
	if !identifier.MatchString(request.Action) || request.User < 0 || len(request.Accepted) > 1_024 {
		writeError(w, 422, "invalid_settlement")
		return
	}
	points, err := s.store.settle(r.Context(), request)
	switch {
	case errors.Is(err, errRunning):
		writeError(w, 409, "attempt_running")
	case errors.Is(err, errIdentity):
		writeError(w, 403, "invalid_action_owner")
	case err != nil:
		writeError(w, 503, "storage_unavailable")
	default:
		writeJSON(w, 200, map[string]int64{"points": points})
	}
}

func run(ctx context.Context) error {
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
	cache := redis.NewClient(opts)
	defer cache.Close()
	sdk, err := newAdapter(context.WithoutCancel(ctx), cfg)
	if err != nil {
		return fmt.Errorf("initialize Bifrost: %w", err)
	}
	defer sdk.close()
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = idleTimeout
	transport.MaxIdleConns = 256
	transport.MaxIdleConnsPerHost = 128
	s := &server{cfg: cfg, store: store{db: db, cfg: cfg}, redis: cache, sdk: sdk,
		http: &http.Client{Transport: transport, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
	httpServer := &http.Server{Addr: cfg.Listen, Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				recovery, cancel := context.WithTimeout(ctx, 20*time.Second)
				if err := s.store.recover(recovery); err != nil {
					slog.Warn("gateway recovery could not complete")
				}
				cancel()
			}
		}
	}()
	slog.Info("listening", "address", cfg.Listen)
	stopped := make(chan error, 1)
	go func() { stopped <- httpServer.ListenAndServe() }()
	select {
	case err = <-stopped:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), hardTimeout+20*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdown); err != nil {
			_ = httpServer.Close()
			return err
		}
		err = <-stopped
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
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
