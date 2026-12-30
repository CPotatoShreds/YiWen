package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type apiError struct {
	status int
	detail string
}

func (e apiError) Error() string   { return e.detail }
func invalid(detail string) error  { return apiError{422, detail} }
func conflict(detail string) error { return apiError{409, detail} }
func publicError(w http.ResponseWriter, status int, code, detail string) {
	w.Header().Set("X-Error-Code", code)
	writeJSON(w, status, object{"code": code, "detail": detail})
}
func fail(w http.ResponseWriter, err error) {
	var ae apiError
	var pg *pgconn.PgError
	switch {
	case errors.As(err, &ae):
		writeJSON(w, ae.status, object{"detail": ae.detail})
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, 404, object{"detail": "记录不存在"})
	case errors.As(err, &pg) && pg.Code == "23505":
		writeJSON(w, 409, object{"detail": "操作正在进行或已存在"})
	default:
		slog.Error("AI operation failed", "error", err)
		publicError(w, 503, "SERVICE_UNAVAILABLE", "服务暂时不可用，请稍后重试。")
	}
}
func str(o object, k string) string { v, _ := o[k].(string); return v }
func num(o object, k string) int {
	switch v := o[k].(type) {
	case float64:
		return int(v)
	case int:
		return v
	case int64:
		return int(v)
	}
	return 0
}
func obj(o object, k string) object {
	v, _ := o[k].(object)
	if v == nil {
		return object{}
	}
	return v
}
func list(o object, k string) []object {
	if a, ok := o[k].([]object); ok {
		return a
	}
	a, _ := o[k].([]any)
	out := make([]object, 0, len(a))
	for _, item := range a {
		if row, ok := item.(object); ok {
			out = append(out, row)
		}
	}
	return out
}
func pick(o object, keys ...string) object {
	result := object{}
	for _, k := range keys {
		if v, ok := o[k]; ok {
			result[k] = v
		}
	}
	return result
}
func timestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000000") }

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func one(ctx context.Context, q queryer, sql string, args ...any) (object, error) {
	var data object
	err := q.QueryRow(ctx, sql, args...).Scan(&data)
	return data, err
}

type identity struct {
	uid   int64
	admin bool
}

func (s *server) authenticate(r *http.Request) (identity, error) {
	scheme, raw, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(scheme, "Bearer") {
		raw = ""
	}
	if raw == "" {
		if c, e := r.Cookie(env("AUTH_COOKIE_NAME", "ynfight_session")); e == nil {
			raw = c.Value
		}
	}
	if raw == "" {
		return identity{}, errIdentity
	}
	type session struct {
		jwt.RegisteredClaims
		SID string `json:"sid"`
	}
	claims := &session{}
	token, err := jwt.ParseWithClaims(raw, claims, func(*jwt.Token) (any, error) { return s.sessionKey, nil }, jwt.WithValidMethods([]string{env("JWT_ALGORITHM", "HS256")}), jwt.WithExpirationRequired())
	uid, e := strconv.ParseInt(claims.Subject, 10, 64)
	if len(s.sessionKey) == 0 || err != nil || !token.Valid || e != nil || uid < 1 || uuid.Validate(claims.SID) != nil {
		return identity{}, errIdentity
	}
	u := identity{uid: uid}
	err = s.store.db.QueryRow(r.Context(), `SELECT role='admin' FROM users u WHERE id=$1 AND deleted_at IS NULL
 AND EXISTS(SELECT 1 FROM refresh_tokens WHERE user_id=u.id AND session_id=$2 AND revoked_at IS NULL AND expires_at>now() AT TIME ZONE 'UTC')`, uid, claims.SID).Scan(&u.admin)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity{}, errIdentity
	}
	return u, err
}

type endpoint func(http.ResponseWriter, *http.Request, identity)

func (s *server) publicAPI() http.Handler {
	mux := http.NewServeMux()
	bind := func(pattern string, h endpoint) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodHead {
				r.Method = http.MethodGet
			}
			u, err := s.authenticate(r)
			if err != nil && !errors.Is(err, errIdentity) {
				fail(w, err)
				return
			}
			if errors.Is(err, errIdentity) {
				w.Header().Set("WWW-Authenticate", "Bearer")
				publicError(w, 401, "UNAUTHORIZED", "无效或过期的凭证")
				return
			}
			if strings.HasPrefix(r.URL.Path, "/api/admin/") && !u.admin {
				fail(w, apiError{403, "需要管理员权限"})
				return
			}
			if id := r.PathValue("id"); id != "" && !strings.Contains(pattern, "llm-profiles") {
				parsed, e := uuid.Parse(id)
				if e != nil {
					fail(w, invalid("无效的标识"))
					return
				}
				r.SetPathValue("id", parsed.String())
			}
			r.Header.Set("X-LLM-User", strconv.FormatInt(u.uid, 10))
			h(w, r, u)
		})
	}
	bind("GET /api/llm/providers", func(w http.ResponseWriter, r *http.Request, u identity) { writeJSON(w, 200, providers) })
	for path, h := range map[string]http.HandlerFunc{
		"GET /api/llm/credits": s.wallet, "POST /api/llm/credits/check-in": s.wallet, "GET /api/llm/usage": s.history,
		"PUT /api/llm/selection": s.selection,
		"GET /api/llm-profiles":  s.profiles, "POST /api/llm-profiles": s.profiles, "PUT /api/llm-profiles/{id}": s.profileByID, "DELETE /api/llm-profiles/{id}": s.profileByID,
		"POST /api/llm-profiles/{id}/activate": s.profileByID, "POST /api/llm-profiles/{id}/test": s.testProfile} {
		bind(path, func(w http.ResponseWriter, r *http.Request, _ identity) {
			if path == "POST /api/llm-profiles" && !secureTransport(r) {
				publicError(w, 403, "LLM_KEY_HTTPS_REQUIRED", "请通过 HTTPS 提交模型密钥。")
				return
			}
			h(publicWriter{w}, r)
		})
	}
	bind("POST /api/scenario-rosters/{id}/challenges", s.createChallenge)
	bind("POST /api/levels/{id}/challenges", s.createChallenge)
	bind("GET /api/scenario-challenges/{id}", s.detail)
	bind("GET /api/scenario-challenges/{id}/stream", s.stream)
	bind("POST /api/scenario-challenges/{id}/retry", s.retryChallenge)
	for _, path := range []string{"guess", "guess/verify"} {
		bind("POST /api/scenario-challenges/{id}/"+path, s.command)
	}
	for _, path := range []string{"GET /api/levels", "GET /api/levels/{id}", "GET /api/admin/levels", "GET /api/admin/levels/{id}", "POST /api/admin/levels", "PUT /api/admin/levels/{id}", "POST /api/admin/levels/{id}/publish", "POST /api/levels/{id}/inquiries"} {
		bind(path, s.level)
	}
	return mux
}

type publicWriter struct{ http.ResponseWriter }

func localHost(host string) bool { return host == "localhost" || net.ParseIP(host).IsLoopback() }
func secureTransport(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if os.Getenv("AI_TRUST_PROXY") == "true" && r.Header.Get("X-Forwarded-Proto") == "https" {
		return true
	}
	host := (&url.URL{Host: r.Host}).Hostname()
	origin, e := url.Parse(r.Header.Get("Origin"))
	return e == nil && (origin.String() == "" || localHost(origin.Hostname())) && localHost(host) && localHost(clientIP(r))
}
func clientIP(r *http.Request) string {
	if os.Getenv("AI_TRUST_PROXY") == "true" {
		if x := net.ParseIP(r.Header.Get("X-Real-IP")); x != nil {
			return x.String()
		}
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	return host
}
func enqueue(ctx context.Context, tx pgx.Tx, j job) error {
	if j.Payload == nil {
		j.Payload = object{}
	}
	_, err := tx.Exec(ctx, `INSERT INTO llm_gateway.jobs(id,kind,target,user_id,payload) VALUES ($1,$2,$3,$4,$5)`, j.ID, j.Kind, j.Target, j.User, j.Payload)
	return err
}
func snapshot(scene object) object {
	fields := pick(scene, "id", "slug", "name", "subtitle", "introduction", "background", "rules", "victory_condition", "judgement_rules")
	if scene["level_number"] != nil {
		fields["level_number"] = scene["level_number"]
		fields["ability_revision"] = scene["ability_revision"]
	}
	return fields
}

func requireVolumes(ctx context.Context, tx pgx.Tx, uid int64) error {
	var unlocked bool
	if err := tx.QueryRow(ctx, "SELECT volumes_unlocked($1)", uid).Scan(&unlocked); err != nil {
		return err
	}
	if !unlocked {
		return apiError{403, "请先通过入世集前三篇"}
	}
	return nil
}

func (s *server) retryChallenge(w http.ResponseWriter, r *http.Request, u identity) {
	ctx, id := r.Context(), r.PathValue("id")
	var input struct {
		Lanes []string `json:"lanes"`
	}
	if r.Body != nil {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&input); err != nil && !errors.Is(err, io.EOF) {
			fail(w, invalid("无效的重试视角"))
			return
		}
	}
	validLane := map[string]bool{}
	for _, lane := range lanes {
		validLane[lane] = true
	}
	for _, lane := range input.Lanes {
		if !validLane[lane] {
			fail(w, invalid("无效的重试视角"))
			return
		}
	}
	var out object
	err := pgx.BeginFunc(ctx, s.store.db, func(tx pgx.Tx) error {
		c, err := one(ctx, tx, "SELECT to_jsonb(c) FROM scenario_challenge_runs c WHERE id=$1 FOR UPDATE", id)
		if err != nil {
			return err
		}
		if int64(num(c, "challenger_id")) != u.uid {
			return apiError{403, "仅挑战者可重试"}
		}
		if obj(c, "scenario_snapshot")["level_number"] == nil {
			if err := requireVolumes(ctx, tx, u.uid); err != nil {
				return err
			}
		}
		status := str(c, "status")
		derived := obj(c, "derived")
		states := obj(derived, "narration_status")
		failed := []string{}
		for _, lane := range lanes {
			if states[lane] == "unavailable" {
				failed = append(failed, lane)
			}
		}
		kind := ""
		switch {
		case status == "failed":
			if len(input.Lanes) > 0 {
				return invalid("整局重试不能指定视角")
			}
			kind = "full"
		case (status == "won" || status == "lost") && len(failed) > 0:
			if len(input.Lanes) > 0 {
				for _, lane := range input.Lanes {
					if states[lane] != "unavailable" {
						return conflict("该视角当前无需重试")
					}
				}
				failed = input.Lanes
			}
			kind = "narration"
		case status == "resolving":
			return conflict("推演正在进行，请稍候")
		default:
			return conflict("当前无需重试")
		}
		var active bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM llm_gateway.jobs
			WHERE target=$1 AND kind='battle' AND state IN ('ready','running'))`, id).Scan(&active); err != nil {
			return err
		}
		if active {
			return conflict("推演正在重试，请稍候")
		}
		if kind == "full" {
			messages := []object{}
			for _, m := range list(c, "messages") {
				if m["role"] != "views" {
					messages = append(messages, m)
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET status='resolving',finished_at=NULL,won=NULL,messages=$2,derived='{}' WHERE id=$1`, id, messages); err != nil {
				return err
			}
		} else {
			for _, lane := range failed {
				states[lane] = "retrying"
			}
			derived["narration_status"] = states
			delete(derived, "failure_reason")
			if _, err := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET derived=$2 WHERE id=$1", id, derived); err != nil {
				return err
			}
		}
		jobID := "retry:" + id + ":" + uuid.NewString()
		payload := object{"retry": kind}
		if kind == "narration" {
			payload["lanes"] = failed
		}
		if err := enqueue(ctx, tx, job{ID: jobID, Kind: "battle", Target: id, User: u.uid, Payload: payload}); err != nil {
			return err
		}
		out = object{"status": "accepted", "retry": kind, "job_id": jobID}
		if kind == "narration" {
			out["lanes"] = failed
		}
		return nil
	})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 202, out)
}

func (s *server) createChallenge(w http.ResponseWriter, r *http.Request, u identity) {
	var input struct {
		Character string  `json:"character_id"`
		Strategy  *string `json:"strategy"`
		Request   *string `json:"request_id"`
	}
	if !decode(w, r, &input) {
		return
	}
	level := strings.HasPrefix(r.URL.Path, "/api/levels/")
	character, characterErr := uuid.Parse(input.Character)
	if characterErr != nil || input.Strategy == nil || input.Request == nil {
		fail(w, invalid("开始推演时须同时提交策略和请求标识，策略可留空"))
		return
	}
	input.Character = character.String()
	requestID, err := uuid.Parse(*input.Request)
	if err != nil || utf8.RuneCountInString(*input.Strategy) > 1000 {
		fail(w, invalid("无效的请求标识或策略"))
		return
	}
	id, roster, ctx := requestID.String(), r.PathValue("id"), r.Context()
	strategy := strings.TrimSpace(*input.Strategy)
	cap, _ := strconv.Atoi(strings.Split(env("RATELIMIT_CHALLENGE", "30/minute"), "/")[0])
	count, e := s.redis.Eval(ctx, `local n=redis.call("incr",KEYS[1]);if n==1 then redis.call("expire",KEYS[1],60) end;return n`, []string{"challenge:" + clientIP(r)}).Int()
	if e != nil {
		fail(w, e)
		return
	}
	if count > max(1, cap) {
		fail(w, apiError{429, "操作过于频繁，请稍后重试"})
		return
	}
	var out object
	err = pgx.BeginFunc(ctx, s.store.db, func(tx pgx.Tx) error {
		if !level {
			if err := requireVolumes(ctx, tx, u.uid); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", id); err != nil {
			return err
		}
		prev, err := one(ctx, tx, `SELECT to_jsonb(c) FROM scenario_challenge_runs c WHERE id=$1`, id)
		if err == nil {
			m := list(prev, "messages")
			if str(prev, "roster_id") != roster || int64(num(prev, "challenger_id")) != u.uid || str(obj(prev, "challenger_snapshot"), "character_id") != input.Character || len(m) == 0 || str(m[0], "text") != strategy {
				return conflict("请求标识已用于另一场挑战")
			}
			out = pick(prev, "id", "roster_id", "status", "is_trial", "created_at")
			out["scenario_id"] = obj(prev, "scenario_snapshot")["id"]
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		var scene, foe object
		err = tx.QueryRow(ctx, `SELECT to_jsonb(s),to_jsonb(r) FROM scenarios s JOIN scenario_rosters r ON r.scenario_id=s.id WHERE r.id=$1 AND s.status='published' AND r.state='published' AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND (s.level_number IS NOT NULL)=$2 FOR SHARE OF s`, roster, level).Scan(&scene, &foe)
		if err != nil {
			return err
		}
		if level {
			if err = levelAccess(ctx, tx, scene, u.uid); err != nil {
				return err
			}
		}
		trial := int64(num(foe, "owner_id")) == u.uid
		var player object
		err = tx.QueryRow(ctx, `SELECT json_build_object('character_id',c.id,'character_name',c.name,'character_bio',c.bio,'abilities',
 (SELECT json_agg(json_build_object('name',a.name,'effect',a.effect,'detail',a.detail) ORDER BY ca.position)
 FROM character_abilities ca JOIN abilities a ON a.id=ca.ability_id WHERE ca.character_id=c.id AND a.owner_id=c.owner_id))
 FROM characters c WHERE c.id=$1 AND c.owner_id=$2`, input.Character, u.uid).Scan(&player)
		if err != nil {
			return err
		}
		if n := len(list(player, "abilities")); n < 1 || n > 4 {
			return apiError{400, "奇人必须装配 1-4 门奇术"}
		}
		arts, err := rosterArts(ctx, tx, roster, str(foe, "current_revision_id"))
		if err != nil {
			return err
		}
		opponent := pick(foe, "character_name", "character_bio", "guidance")
		opponent["abilities"] = arts
		var attempts int
		var cards []object
		add := 1
		if trial {
			add = 0
		}
		err = tx.QueryRow(ctx, `INSERT INTO scenario_roster_progress (roster_id,challenger_id,attempts) VALUES($1,$2,$3)
 ON CONFLICT(roster_id,challenger_id) DO UPDATE SET attempts=scenario_roster_progress.attempts+$3,updated_at=now()
 RETURNING attempts,cracked_cards`, roster, u.uid, add).Scan(&attempts, &cards)
		if err != nil {
			return err
		}
		if trial {
			attempts = 1
		} else if !level {
			if _, err = tx.Exec(ctx, "UPDATE scenario_rosters SET challenge_count=challenge_count+1 WHERE id=$1", roster); err != nil {
				return err
			}
		}
		if err = enqueue(ctx, tx, job{ID: "battle:" + id, Kind: "battle", Target: id, User: u.uid}); err != nil {
			return err
		}
		out, err = one(ctx, tx, `INSERT INTO scenario_challenge_runs AS c(id,roster_id,challenger_id,is_trial,scenario_snapshot,roster_snapshot,challenger_snapshot,status,challenge_number,messages,text_unlocked)
 VALUES($1,$2,$3,$4,$5,$6,$7,'resolving',$8,$9,$10)
 RETURNING json_build_object('id',id,'roster_id',roster_id,'scenario_id',scenario_snapshot->>'id','status',status,'is_trial',is_trial,'created_at',created_at)`, id, roster, u.uid, trial, snapshot(scene), opponent, player, attempts, []object{actionMessage(strategy)}, level && allCracked(cards, len(arts)))
		return err
	})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 201, out)
}

func actionMessage(text string) object {
	return object{"role": "challenger", "text": text, "skipped": text == "", "created_at": timestamp()}
}
func rosterArts(ctx context.Context, q queryer, id, revision string) ([]object, error) {
	sql := `SELECT coalesce(json_agg(json_build_object('name',name,'effect',effect,'detail',detail) ORDER BY position),'[]') FROM scenario_roster_abilities WHERE roster_id=$1`
	if revision != "" {
		sql = strings.Replace(sql, "scenario_roster_abilities WHERE roster_id", "scenario_roster_revision_abilities WHERE revision_id", 1)
		id = revision
	}
	var arts []object
	err := q.QueryRow(ctx, sql, id).Scan(&arts)
	return arts, err
}

func (s *server) command(w http.ResponseWriter, r *http.Request, u identity) {
	ctx, id := r.Context(), r.PathValue("id")
	verify := strings.HasSuffix(r.URL.Path, "/verify")
	var data object
	if !verify && !decode(w, r, &data) {
		return
	}
	var out object
	err := pgx.BeginFunc(ctx, s.store.db, func(tx pgx.Tx) error {
		var roster string
		if err := tx.QueryRow(ctx, "SELECT roster_id::text FROM scenario_challenge_runs WHERE id=$1 AND challenger_id=$2", id, u.uid).Scan(&roster); err != nil {
			return err
		}
		p, err := progress(ctx, tx, roster, u.uid)
		if err != nil {
			return err
		}
		c, err := one(ctx, tx, "SELECT to_jsonb(c) FROM scenario_challenge_runs c WHERE id=$1 FOR UPDATE", id)
		if err != nil {
			return err
		}
		if obj(c, "scenario_snapshot")["level_number"] == nil {
			if err := requireVolumes(ctx, tx, u.uid); err != nil {
				return err
			}
		}
		out, err = beginGuess(ctx, tx, u.uid, c, p, data, verify)
		return err
	})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 202, out)
}
func progress(ctx context.Context, tx pgx.Tx, roster string, user int64) (object, error) {
	return one(ctx, tx, "SELECT to_jsonb(p) FROM scenario_roster_progress p WHERE roster_id=$1 AND challenger_id=$2 FOR UPDATE", roster, user)
}
