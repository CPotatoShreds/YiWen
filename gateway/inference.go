package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func (s *server) route(ctx context.Context, c call, decision bool, role string) (route, error) {
	p := route{Source: "platform", Provider: "platform", Model: s.cfg.Model, URL: s.cfg.PlatformURL,
		Key: s.cfg.PlatformKey}
	if decision {
		p.Provider, p.Model, p.URL, p.Key = "openrouter", s.cfg.Primary, s.cfg.DecisionURL, s.cfg.DecisionKey
		if role == "challenger" {
			p.Model = s.cfg.Challenger
		} else if role != "primary" {
			return route{}, errMissingCredential
		}
	}
	multiplier, configured := s.cfg.Multipliers[p.Model]
	p.Multiplier = multiplier
	platformReady := p.Model != "" && p.Key != "" && p.URL != "" && configured
	// The normal side-view outline can contain hidden details. The owned
	// variants are emitted only when the challenger also owns the imprint.
	personalNode := c.Node == "understanding" || c.Node == "scenario_narration_challenger_owned" ||
		c.Node == "scenario_narration_guardian_owned"
	if decision || !personalNode {
		if !platformReady || c.Number != 0 {
			return route{}, errMissingCredential
		}
		return p, nil
	}
	personal, err := s.store.personalRoute(ctx, c.User, 0)
	personalReady := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) && !errors.Is(err, errMissingCredential) {
		return route{}, err
	}
	if c.Number == 1 {
		var initial string
		err := s.store.db.QueryRow(ctx, `SELECT source FROM llm_gateway.attempts
			WHERE action_id=$1 AND node=$2 AND step=$3 AND number=0`, c.Action, c.Node, c.Step).Scan(&initial)
		switch {
		case err == nil && initial == "personal" && platformReady:
			return p, nil
		case err == nil && initial == "platform" && personalReady:
			return personal, nil
		case err == nil:
			return route{}, errMissingCredential
		case !errors.Is(err, pgx.ErrNoRows):
			return route{}, err
		}
	}
	var options []route
	state, err := s.store.wallet(ctx, c.User, false, "")
	if err != nil {
		return route{}, err
	}
	if state.Preference == "personal" && personalReady {
		options = append(options, personal)
	}
	if platformReady {
		options = append(options, p)
	}
	if state.Preference == "platform" && personalReady {
		options = append(options, personal)
	}
	if c.Number >= len(options) {
		return route{}, errMissingCredential
	}
	return options[c.Number], nil
}

func errorResponse(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errMissingCredential):
		writeError(w, 422, "credential_missing")
	case errors.Is(err, errNoPoints):
		writeError(w, 402, "insufficient_points")
	case errors.Is(err, errBudget):
		writeError(w, 429, "budget_exhausted")
	case errors.Is(err, errBudgetPending):
		writeError(w, 429, "budget_pending")
	case errors.Is(err, errLimited):
		writeError(w, 429, "rate_limited")
	case errors.Is(err, errDuplicate):
		writeError(w, 409, "attempt_already_started")
	case errors.Is(err, errIdentity):
		writeError(w, 403, "invalid_action_owner")
	default:
		writeError(w, 503, "gateway_unavailable")
	}
}

func normalizedRequest(body map[string]json.RawMessage, r route, decision, stream bool) ([]byte, int, error) {
	body["model"], _ = json.Marshal(r.Model)
	limit := 4_096
	if !decision {
		for _, name := range []string{"max_tokens", "max_completion_tokens"} {
			if value, exists := body[name]; exists {
				if err := json.Unmarshal(value, &limit); err != nil || limit < 1 || limit > maxTokens {
					return nil, 0, errors.New("invalid token limit")
				}
			}
		}
		delete(body, "max_completion_tokens")
		name := "max_tokens"
		openAI := r.Provider == "openai" || r.URL == "https://api.openai.com/v1"
		if openAI || r.Model == "MiniMax-M3" {
			delete(body, "max_tokens")
			name = "max_completion_tokens"
		}
		body[name], _ = json.Marshal(limit)
		if stream {
			body["stream_options"] = json.RawMessage(`{"include_usage":true}`)
		}
		if openAI {
			body["store"] = json.RawMessage("false")
		}
		if r.Provider == "deepseek" || strings.HasPrefix(strings.TrimPrefix(r.Model, "cn:"), "deepseek") ||
			r.Model == "kimi-k2.6" || r.Model == "glm-4.7" || r.Model == "MiniMax-M3" {
			body["thinking"] = json.RawMessage(`{"type":"disabled"}`)
		}
		if r.Model == "kimi-k2.6" {
			delete(body, "temperature")
		}
		if r.Model == "MiniMax-M3" {
			body["reasoning_split"] = json.RawMessage("true")
		}
		if _, tools := body["tools"]; tools && (r.Provider == "glm" || r.Model == "glm-4.7" || r.Model == "MiniMax-M3") {
			body["tool_choice"] = json.RawMessage(`"auto"`)
		}
		if r.Provider == "dashscope" || strings.HasPrefix(r.URL, "https://dashscope.aliyuncs.com/") {
			body["enable_thinking"] = json.RawMessage("false")
		} else if strings.HasPrefix(r.Model, "qwen") {
			body["chat_template_kwargs"] = json.RawMessage(`{"enable_thinking":false}`)
		}
	}
	data, err := json.Marshal(body)
	return data, limit, err
}

type modelOutput struct {
	Content   json.RawMessage `json:"content"`
	Reasoning string          `json:"reasoning_content"`
	Tools     []struct {
		Function struct {
			Arguments string `json:"arguments"`
		} `json:"function"`
	} `json:"tool_calls"`
}

func (output modelOutput) size() int {
	var content string
	_ = json.Unmarshal(output.Content, &content)
	size := len(content) + len(output.Reasoning)
	for _, tool := range output.Tools {
		size += len(tool.Function.Arguments)
	}
	return size
}

func wireUsage(raw []byte) (u usage, finished bool, outputBytes int) {
	var frame struct {
		Usage *struct {
			Prompt     *int64 `json:"prompt_tokens"`
			Completion *int64 `json:"completion_tokens"`
			Input      *int64 `json:"input_tokens"`
			Output     *int64 `json:"output_tokens"`
		} `json:"usage"`
		Choices []struct {
			Finish  string      `json:"finish_reason"`
			Message modelOutput `json:"message"`
			Delta   modelOutput `json:"delta"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &frame) != nil {
		return usage{}, false, 0
	}
	if frame.Usage != nil {
		prompt, output := frame.Usage.Prompt, frame.Usage.Completion
		if prompt == nil {
			prompt = frame.Usage.Input
		}
		if output == nil {
			output = frame.Usage.Output
		}
		if prompt != nil && output != nil && *prompt >= 0 && *output >= 0 &&
			*prompt <= 20_000_000 && *output <= 20_000_000 {
			u = usage{Input: *prompt, Output: *output, Known: true}
		}
	}
	for _, choice := range frame.Choices {
		finished = finished || choice.Finish != ""
		outputBytes += choice.Message.size() + choice.Delta.size()
	}
	return
}

var (
	errUnknown                 = errors.New("indeterminate upstream execution")
	errExecutionPending        = errors.New("execution state temporarily unavailable")
	errInvalidProviderResponse = errors.New("invalid upstream response")
)

func failureReason(err error) string {
	switch {
	case errors.Is(err, errBudget):
		return errBudget.Error()
	case errors.Is(err, errBudgetPending):
		return errBudgetPending.Error()
	default:
		return ""
	}
}

func failureMessage(reason, fallback string) string {
	switch reason {
	case "budget_exhausted":
		return "平台日额度已耗尽"
	case "budget_pending":
		return "平台额度正在核销，请稍后再试。"
	default:
		return fallback
	}
}

func resultKey(c call) string {
	return fmt.Sprintf("result:%s/%s/%s/%d", c.Action, c.Node, c.Step, c.Number)
}
func (s *server) replay(ctx context.Context, c call) ([]byte, error) {
	var state string
	var sealed []byte
	var unknown, expired bool
	err := s.store.db.QueryRow(ctx, `SELECT t.state,t.result,t.uncertain,t.authorization_id,
		t.recovery_at<=clock_timestamp()
		FROM llm_gateway.attempts t JOIN llm_gateway.actions a ON a.id=t.action_id
		WHERE t.action_id=$1 AND t.node=$2 AND t.step=$3 AND t.number=$4 AND a.user_id=$5`,
		c.Action, c.Node, c.Step, c.Number, c.User).Scan(&state, &sealed, &unknown, &c.Authorization, &expired)
	if err != nil {
		return nil, err
	}
	if state == "running" {
		if expired {
			c.Uncertain, c.Expire = true, true
			if err := s.store.complete(ctx, c, usage{}, usage{}, false, false); err != nil {
				return nil, err
			}
		}
		return nil, errRunning
	}
	if unknown || state == "succeeded" && len(sealed) == 0 {
		return nil, errUnknown
	}
	if state != "succeeded" {
		return nil, errDuplicate
	}
	data, err := s.store.secret(c.User, resultKey(c), sealed)
	if err != nil {
		return nil, errUnknown
	}
	return []byte(data), nil
}

func (s *server) awaitAttempt(ctx context.Context, c call) ([]byte, error) {
	for {
		raw, err := s.replay(ctx, c)
		switch {
		case errors.Is(err, errRunning):
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(250 * time.Millisecond):
			}
		case err == nil, errors.Is(err, pgx.ErrNoRows), errors.Is(err, errUnknown), errors.Is(err, errDuplicate):
			return raw, err
		default:
			return nil, fmt.Errorf("%w: %v", errExecutionPending, err)
		}
	}
}

func (s *server) execute(parent context.Context, c call, body map[string]json.RawMessage, role string, onFrame func([]byte) error) ([]byte, error) {
	start := time.Now()
	raw, err := s.awaitAttempt(parent, c)
	if !errors.Is(err, pgx.ErrNoRows) {
		if err == nil {
			s.stats.replayed.Add(1)
		}
		return raw, err
	}
	s.stats.total.Add(1)
	admitted := false
	defer func() {
		if !admitted {
			s.stats.rejected.Add(1)
		}
	}()
	decision := role != ""
	stream := string(body["stream"]) == "true" && !decision
	route, err := s.route(parent, c, decision, role)
	if err != nil {
		if errors.Is(err, errMissingCredential) {
			return nil, err
		}
		return nil, fmt.Errorf("%w: %v", errExecutionPending, err)
	}
	data, maxOutput, err := normalizedRequest(body, route, decision, stream)
	if err != nil || len(data) > maxBody {
		return nil, errors.New("invalid_request")
	}
	maxDuration := hardTimeout
	if decision {
		maxDuration = decisionTime
	}
	c.Timeout = maxDuration
	c.Authorization = uuid.NewString()
	ctx, cancel := context.WithTimeout(parent, maxDuration)
	defer cancel()
	inputBound := len(data) + 256
	bound := usage{Input: int64(inputBound), Output: int64(maxOutput)}
	for {
		release, err := s.admission(ctx, c, route, bound)
		if err == nil {
			defer release()
			break
		}
		if errors.Is(err, errRunning) || errors.Is(err, errDuplicate) {
			raw, replayErr := s.awaitAttempt(parent, c)
			if errors.Is(err, errRunning) && errors.Is(replayErr, pgx.ErrNoRows) {
				// The previous owner may have proved the call unsent and
				// released its authorization while we were waiting.
				select {
				case <-ctx.Done():
					return nil, errExecutionPending
				case <-time.After(250 * time.Millisecond):
					continue
				}
			}
			if !errors.Is(replayErr, pgx.ErrNoRows) {
				if replayErr == nil {
					s.stats.replayed.Add(1)
				}
				return raw, replayErr
			}
		}
		return nil, err
	}
	admitted = true
	s.stats.active.Add(1)
	defer s.stats.active.Add(-1)
	s.stats.admitted.Add(1)
	s.stats.admissionNanos.Add(uint64(time.Since(start)))
	var content strings.Builder
	var measured usage
	var streamed, finish, consumed bool
	total, generated := 0, 0
	frame := func(raw []byte) error {
		total += len(raw)
		if total > maxResponse {
			return errors.New("stream is too large")
		}
		value, ended, size := wireUsage(raw)
		generated += size
		finish = finish || ended
		if value.Known {
			measured = value
		}
		if !streamed {
			s.stats.firstFrames.Add(1)
			s.stats.firstFrameNanos.Add(uint64(time.Since(start)))
			streamed = true
		}
		var part struct {
			Choices []struct{ Delta struct{ Content string } }
		}
		if err := json.Unmarshal(raw, &part); err != nil {
			return err
		}
		for _, v := range part.Choices {
			content.WriteString(v.Delta.Content)
		}
		if onFrame != nil {
			return onFrame(raw)
		}
		return nil
	}
	deadline, _ := ctx.Deadline()
	if !time.Now().Before(deadline) {
		return nil, s.finishUnsent(c, context.DeadlineExceeded)
	}
	if err := ctx.Err(); err != nil {
		return nil, s.finishUnsent(c, err)
	}
	response, err := s.direct(ctx, route, data, decision, stream, frame)
	if !stream && err == nil {
		measured, _, generated = wireUsage(response)
		if len(response) > maxResponse {
			err = errors.New("upstream response is too large")
		}
	}
	if stream && err == nil && !finish {
		err = errors.New("upstream stream ended without completion")
	}
	// A complete response may be unusable, while a timeout or broken stream
	// leaves execution indeterminate. Only the former can take a known fallback.
	completeResponse := err == nil || errors.Is(err, errInvalidProviderResponse)
	var upstream upstreamError
	if errors.As(err, &upstream) {
		// An upstream that rejects before execution need not be charged.
		consumed = upstream.status == 408 || upstream.status >= 500 || streamed
	} else {
		consumed = true
	}
	estimate := usage{Input: int64((len(data) + 1) / 2), Output: int64(min(maxOutput, (generated+1)/2))}
	if stream {
		response, _ = json.Marshal(content.String())
	}
	if err == nil {
		c.Result, err = s.store.seal(c.User, resultKey(c), string(response))
	}
	c.Uncertain = err != nil && consumed && !completeResponse
	if recordErr := s.recordAttempt(c, measured, estimate, err == nil, !consumed); recordErr != nil {
		return nil, fmt.Errorf("%w: %v", errExecutionPending, recordErr)
	}
	if consumed && !measured.Known && route.Source == "platform" {
		s.stats.estimated.Add(1)
	}
	if upstream.status == http.StatusTooManyRequests {
		s.stats.upstream429.Add(1)
	}
	if err != nil {
		slog.Warn("model attempt failed", "node", c.Node, "provider", route.Provider, "source", route.Source)
		if c.Uncertain {
			return nil, errUnknown
		}
		return nil, err
	}
	s.stats.success.Add(1)
	return response, nil
}

func (s *server) finishUnsent(c call, cause error) error {
	c.Unsent = true
	if err := s.recordAttempt(c, usage{}, usage{}, false, true); err != nil {
		return fmt.Errorf("%w: %v", errExecutionPending, err)
	}
	return cause
}

func (s *server) admission(ctx context.Context, c call, r route, tokens usage) (func(), error) {
	key := strconv.FormatInt(c.User, 10)
	bound, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	for delay := 50 * time.Millisecond; ; delay = min(time.Second, delay*2) {
		done := func() {}
		if s.queue != nil {
			var err error
			done, err = s.queue.Acquire(bound, key)
			if err != nil {
				return nil, errLimited
			}
		}
		err := s.store.reserve(bound, c, r, tokens)
		if err == nil {
			return done, nil
		}
		done()
		switch {
		case errors.Is(err, errLimited), errors.Is(err, errBudgetPending):
		case errors.Is(err, errNoPoints), errors.Is(err, errBudget), errors.Is(err, errRunning), errors.Is(err, errUnknown),
			errors.Is(err, errDuplicate), errors.Is(err, errIdentity), errors.Is(err, context.Canceled):
			return nil, err
		default:
			return nil, fmt.Errorf("%w: %v", errExecutionPending, err)
		}
		select {
		case <-bound.Done():
			return nil, err
		case <-time.After(delay):
		}
	}
}
func (s *server) recordAttempt(c call, actual, estimate usage, succeeded, rejected bool) error {
	var err error
	for attempt := 0; attempt < 2; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		err = s.store.complete(ctx, c, actual, estimate, succeeded, rejected)
		cancel()
		if err == nil {
			return nil
		}
		var dbError *pgconn.PgError
		code := ""
		if errors.As(err, &dbError) {
			code = dbError.Code
		}
		if attempt == 0 && (errors.Is(err, context.DeadlineExceeded) || code == "40001" || code == "40P01") {
			s.stats.recordRetries.Add(1)
			time.Sleep(time.Duration(25+rand.IntN(100)) * time.Millisecond)
			continue
		}
		slog.Warn("failed to persist model usage", "sqlstate", code, "timeout", errors.Is(err, context.DeadlineExceeded))
		break
	}
	return err
}

type upstreamError struct{ status int }

func (e upstreamError) Error() string { return fmt.Sprintf("upstream status %d", e.status) }

// One non-replayable POST per committed attempt. Decisions uses its native
// response shape and all chat routes use the OpenAI-compatible endpoints.
func (s *server) direct(ctx context.Context, r route, body []byte, decision, stream bool, frame func([]byte) error) ([]byte, error) {
	endpoint := r.URL
	if !decision {
		endpoint += "/chat/completions"
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.GetBody = nil
	request.Header.Set("Authorization", "Bearer "+r.Key)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "ynfight/0.2")
	response, err := s.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, upstreamError{response.StatusCode}
	}
	if !stream {
		data, err := io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
		if err != nil {
			return nil, err
		}
		if len(data) > maxResponse || !json.Valid(data) {
			return nil, errInvalidProviderResponse
		}
		return data, err
	}
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 4096), maxResponse)
	timer := time.AfterFunc(idleTimeout, cancel)
	defer timer.Stop()
	for scanner.Scan() {
		line := scanner.Bytes()
		if !timer.Stop() {
			return nil, errors.New("upstream stream read timeout")
		}
		timer.Reset(idleTimeout)
		payload, ok := bytes.CutPrefix(line, []byte("data:"))
		if !ok {
			continue
		}
		payload = bytes.TrimSpace(payload)
		if bytes.Equal(payload, []byte("[DONE]")) {
			return nil, nil
		}
		if !json.Valid(payload) {
			return nil, errors.New("invalid stream frame")
		}
		if err := frame(payload); err != nil {
			return nil, err
		}
	}
	return nil, scanner.Err()
}

func (s *server) testProfile(w http.ResponseWriter, r *http.Request) {
	user, id, ok := profileParams(w, r)
	if !ok {
		return
	}
	route, err := s.store.personalRoute(r.Context(), user, id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "profile_not_found")
		return
	}
	if err != nil {
		errorResponse(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	_, capability, _ := lookupModel(route.Provider, route.Model)
	body := map[string]json.RawMessage{
		"messages":   json.RawMessage(`[{"role":"user","content":"Call health_check with ok=true."}]`),
		"max_tokens": json.RawMessage("128"),
	}
	if capability.Tools {
		body["tools"] = json.RawMessage(`[{"type":"function","function":{"name":"health_check","parameters":{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}}}]`)
		body["tool_choice"] = json.RawMessage(`{"type":"function","function":{"name":"health_check"}}`)
	}
	probe := func(stream bool, frame func([]byte) error) ([]byte, error) {
		data, limit, err := normalizedRequest(body, route, false, stream)
		if err != nil {
			return nil, err
		}
		request := call{User: user, Action: "profile-test:" + uuid.NewString(), Node: "probe", Step: strconv.FormatInt(id, 10), Timeout: 30 * time.Second}
		release, err := s.admission(ctx, request, route, usage{Input: int64(len(data) + 256), Output: int64(limit)})
		if err != nil {
			return nil, err
		}
		defer release()
		var measured usage
		raw, err := s.direct(ctx, route, data, false, stream, func(data []byte) error {
			if value, _, _ := wireUsage(data); value.Known {
				measured = value
			}
			return frame(data)
		})
		if !stream {
			measured, _, _ = wireUsage(raw)
		}
		request.Uncertain = err != nil
		if writeErr := s.recordAttempt(request, measured, usage{}, err == nil, false); writeErr != nil {
			return nil, writeErr
		}
		finish, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, writeErr := s.store.settle(finish, settlement{Action: request.Action, User: user, Finish: true}); writeErr != nil {
			return nil, writeErr
		}
		return raw, err
	}
	res, err := probe(false, nil)
	result := err == nil && (!capability.Tools || validProbeTool(res))
	if result && capability.Stream {
		delete(body, "tools")
		delete(body, "tool_choice")
		body["messages"] = json.RawMessage(`[{"role":"user","content":"Reply with OK."}]`)
		body["stream"] = json.RawMessage("true")
		ended, output := false, 0
		_, err = probe(true, func(raw []byte) error {
			output += len(raw)
			if output > maxResponse {
				return errors.New("stream is too large")
			}
			_, finished, _ := wireUsage(raw)
			ended = ended || finished
			return nil
		})
		result = err == nil && ended
	}
	if errors.Is(err, errLimited) {
		errorResponse(w, err)
		return
	}
	detail := "连接成功"
	if !result {
		detail = "调用失败，或模型未返回所需的工具调用。请检查凭证、模型与供应商额度。"
	}
	writeJSON(w, 200, map[string]any{"ok": result, "detail": detail})
}

func validProbeTool(response []byte) bool {
	var body struct {
		Choices []struct {
			Message struct {
				Calls []struct {
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(response, &body) != nil {
		return false
	}
	for _, choice := range body.Choices {
		for _, call := range choice.Message.Calls {
			var answer struct {
				OK bool `json:"ok"`
			}
			if call.Function.Name == "health_check" && json.Unmarshal([]byte(call.Function.Arguments), &answer) == nil && answer.OK {
				return true
			}
		}
	}
	return false
}
