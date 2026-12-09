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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func parseCall(r *http.Request) (call, error) {
	c := call{Action: r.Header.Get("X-LLM-Action"), Node: r.Header.Get("X-LLM-Node"),
		Step: r.Header.Get("X-LLM-Step"), Kind: r.Header.Get("X-LLM-Kind")}
	number, numberErr := strconv.Atoi(r.Header.Get("X-LLM-Attempt"))
	c.Number = number
	var userErr error
	if c.Kind != "tutorial" {
		c.User, userErr = requestUser(r)
	}
	if userErr != nil || (c.Kind != "member" && c.Kind != "tutorial") || numberErr != nil || number < 0 || number > 1 ||
		!identifier.MatchString(c.Action) || !identifier.MatchString(c.Node) || !identifier.MatchString(c.Step) {
		return c, errors.New("invalid_call_metadata")
	}
	return c, nil
}

func (s *server) route(ctx context.Context, c call, decision bool, role string) (route, error) {
	p := route{Source: "platform", Provider: "platform", Model: s.cfg.Model, URL: s.cfg.PlatformURL,
		Key: s.cfg.PlatformKey, Bucket: "global", Billable: c.Kind != "tutorial"}
	if decision {
		p.Provider, p.Model, p.URL, p.Key, p.Billable, p.Bucket = "openrouter", s.cfg.Primary, s.cfg.DecisionURL, s.cfg.DecisionKey, false, "decision"
		if role == "challenger" {
			p.Model = s.cfg.Challenger
		} else if role != "primary" {
			return route{}, errMissingCredential
		}
	}
	if c.Kind == "tutorial" {
		p.Bucket = "tutorial"
	}
	p.Rate = s.cfg.Rates[p.Model]
	platformReady := p.Model != "" && p.Key != "" && p.URL != "" && p.Rate.Input > 0
	// The normal side-view outline can contain hidden details. The owned
	// variants are emitted only when the challenger also owns the imprint.
	personalNode := c.Node == "understanding" || c.Node == "scenario_narration_challenger_owned" ||
		c.Node == "scenario_narration_guardian_owned"
	if c.Kind == "tutorial" || decision || !personalNode {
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
			Details    struct {
				Cached int64 `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
			CacheHit int64 `json:"prompt_cache_hit_tokens"`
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
			u = usage{Input: *prompt, Output: *output, Cached: max(frame.Usage.CacheHit, frame.Usage.Details.Cached), Known: true}
		}
	}
	for _, choice := range frame.Choices {
		finished = finished || choice.Finish != ""
		outputBytes += choice.Message.size() + choice.Delta.size()
	}
	return
}

func (s *server) invoke(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	s.stats.total.Add(1)
	admitted := false
	defer func() {
		if !admitted {
			s.stats.rejected.Add(1)
		}
	}()
	c, err := parseCall(r)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	var body map[string]json.RawMessage
	if !decode(w, r, &body) {
		return
	}
	if body == nil {
		writeError(w, 422, "invalid_request")
		return
	}
	decision := r.URL.Path == "/v1/decisions"
	role := r.Header.Get("X-Decision-Role")
	stream := string(body["stream"]) == "true" && !decision
	route, err := s.route(r.Context(), c, decision, role)
	if err != nil {
		errorResponse(w, err)
		return
	}
	data, maxOutput, err := normalizedRequest(body, route, decision, stream)
	if err != nil || len(data) > maxBody {
		writeError(w, 422, "invalid_request")
		return
	}
	maxDuration := hardTimeout
	if decision {
		maxDuration = decisionTime
	}
	ctx, cancel := context.WithTimeout(r.Context(), maxDuration)
	defer cancel()
	// UTF-8 bytes plus framing overhead form a conservative input bound.
	inputBound := len(data) + 256
	bound := route.Rate.cost(usage{Input: int64(inputBound), Output: int64(maxOutput)})
	if err := s.store.reserve(ctx, c, route, bound); err != nil {
		errorResponse(w, err)
		return
	}
	release, err := s.limit(ctx, c, route, inputBound+maxOutput)
	if err != nil {
		_ = s.recordAttempt(c, route, usage{}, usage{}, false, true)
		errorResponse(w, err)
		return
	}
	defer release()
	admitted = true
	s.stats.active.Add(1)
	defer s.stats.active.Add(-1)
	s.stats.admitted.Add(1)
	s.stats.admissionNanos.Add(uint64(time.Since(start)))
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
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("X-Accel-Buffering", "no")
			streamed = true
		}
		controller := http.NewResponseController(w)
		_ = controller.SetWriteDeadline(time.Now().Add(idleTimeout))
		if _, err := fmt.Fprintf(w, "data: %s\n\n", raw); err != nil {
			return err
		}
		return controller.Flush()
	}
	var response []byte
	if !decision && s.sdk.account.urls[sdkProvider(route.Provider)] == route.URL {
		response, err = s.sdk.chat(ctx, route, data, stream, frame)
	} else {
		response, err = s.direct(ctx, route, data, decision, stream, frame)
	}
	if !stream && err == nil {
		measured, _, generated = wireUsage(response)
		if len(response) > maxResponse {
			err = errors.New("upstream response is too large")
		}
	}
	if stream && err == nil && !finish {
		err = errors.New("upstream stream ended without completion")
	}
	var upstream upstreamError
	if errors.As(err, &upstream) {
		// An upstream that rejects before execution need not be charged.
		consumed = upstream.status == 408 || upstream.status >= 500 || streamed
	} else {
		consumed = true
	}
	estimate := usage{Input: int64((len(data) + 1) / 2), Output: int64(min(maxOutput, (generated+1)/2))}
	if recordErr := s.recordAttempt(c, route, measured, estimate, err == nil, !consumed); recordErr != nil {
		err = recordErr
	}
	if consumed && !measured.Known && route.Source == "platform" {
		s.stats.estimated.Add(1)
	}
	if upstream.status == http.StatusTooManyRequests {
		s.stats.upstream429.Add(1)
	}
	if err != nil {
		slog.Warn("model attempt failed", "node", c.Node, "provider", route.Provider, "source", route.Source)
		if streamed {
			_, _ = fmt.Fprint(w, "data: {\"error\":{\"message\":\"upstream_stream_failed\",\"type\":\"gateway_error\"}}\n\n")
			_ = http.NewResponseController(w).Flush()
		} else if upstream.status == http.StatusTooManyRequests {
			writeError(w, 429, "upstream_rate_limited")
		} else {
			writeError(w, 502, "upstream_failed")
		}
		return
	}
	s.stats.success.Add(1)
	if stream {
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		_ = http.NewResponseController(w).Flush()
		return
	}
	writeJSON(w, 200, json.RawMessage(response))
}

func (s *server) recordAttempt(c call, r route, actual, estimate usage, succeeded, rejected bool) error {
	var err error
	for attempt := 0; attempt < 2; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		err = s.store.complete(ctx, c, r, actual, estimate, succeeded, rejected)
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

// Decisions uses the existing native OpenRouter responses (including answer
// probabilities, refusals and provider metadata). HTTP is also useful for a
// trusted local development upstream where the SDK rejects private addresses.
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
		if len(data) > maxResponse || !json.Valid(data) {
			return nil, errors.New("invalid upstream response")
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
		request := call{User: user, Action: "profile-test", Node: "probe", Step: strconv.FormatInt(id, 10)}
		release, err := s.limit(ctx, request, route, len(data)+limit+256)
		if err != nil {
			return nil, err
		}
		defer release()
		return s.sdk.chat(ctx, route, data, stream, frame)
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
