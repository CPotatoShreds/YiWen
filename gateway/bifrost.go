package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
)

const platformProvider schemas.ModelProvider = "platform"

const (
	bifrostMaxRetries     = 2
	bifrostBackoffInitial = 500 * time.Millisecond
	bifrostBackoffMax     = 5 * time.Second
	bifrostRequestTimeout = 120
	bifrostStreamIdle     = 40
)

type bifrostAccount struct {
	cfg configuration
}

func (a bifrostAccount) GetConfiguredProviders() ([]schemas.ModelProvider, error) {
	list := []schemas.ModelProvider{platformProvider, schemas.OpenAI, schemas.DeepSeek, schemas.MiniMax}
	for _, p := range providers {
		switch p.ID {
		case "openai", "deepseek", "minimax":
			continue
		default:
			list = append(list, schemas.ModelProvider(p.ID))
		}
	}
	return list, nil
}

func (a bifrostAccount) GetKeysForProvider(context.Context, schemas.ModelProvider) ([]schemas.Key, error) {
	// Every workflow request supplies its own direct key in the context.
	return nil, nil
}

func (a bifrostAccount) GetConfigForProvider(p schemas.ModelProvider) (*schemas.ProviderConfig, error) {
	network := schemas.NetworkConfig{
		MaxRetries:                     bifrostMaxRetries,
		RetryBackoffInitial:            bifrostBackoffInitial,
		RetryBackoffMax:                bifrostBackoffMax,
		DefaultRequestTimeoutInSeconds: bifrostRequestTimeout,
		StreamIdleTimeoutInSeconds:     bifrostStreamIdle,
		AllowPrivateNetwork:            true,
	}
	if p == platformProvider {
		network.BaseURL = a.cfg.PlatformURL
		return &schemas.ProviderConfig{
			NetworkConfig:            network,
			ConcurrencyAndBufferSize: schemas.DefaultConcurrencyAndBufferSize,
			CustomProviderConfig:     customProvider(a.cfg.PlatformURL),
		}, nil
	}
	for _, item := range providers {
		if item.ID != string(p) {
			continue
		}
		switch item.ID {
		case "openai", "deepseek", "minimax":
			return &schemas.ProviderConfig{
				NetworkConfig:            network,
				ConcurrencyAndBufferSize: schemas.DefaultConcurrencyAndBufferSize,
			}, nil
		default:
			network.BaseURL = item.URL
			return &schemas.ProviderConfig{
				NetworkConfig:            network,
				ConcurrencyAndBufferSize: schemas.DefaultConcurrencyAndBufferSize,
				CustomProviderConfig:     customProvider(item.URL),
			}, nil
		}
	}
	return nil, fmt.Errorf("unknown provider: %s", p)
}

func customProvider(baseURL string) *schemas.CustomProviderConfig {
	base := strings.TrimRight(baseURL, "/")
	return &schemas.CustomProviderConfig{
		BaseProviderType: schemas.OpenAI,
		RequestPathOverrides: map[schemas.RequestType]string{
			schemas.ChatCompletionRequest:       base + "/chat/completions",
			schemas.ChatCompletionStreamRequest: base + "/chat/completions",
		},
	}
}

type chatGateway struct {
	client *bifrost.Bifrost
	stats  *telemetry
}

func newChatGateway(cfg configuration, stats *telemetry) (*chatGateway, error) {
	client, err := bifrost.Init(context.Background(), schemas.BifrostConfig{Account: bifrostAccount{cfg: cfg}})
	if err != nil {
		return nil, err
	}
	return &chatGateway{client: client, stats: stats}, nil
}

func (g *chatGateway) Close() {
	if g != nil && g.client != nil {
		g.client.Shutdown()
	}
}

func (s *server) ensureChat() (*chatGateway, error) {
	if s.chat != nil {
		return s.chat, nil
	}
	g, err := newChatGateway(s.cfg, &s.stats)
	if err != nil {
		return nil, err
	}
	s.chat = g
	return g, nil
}

func (g *chatGateway) noteRetries(ctx *schemas.BifrostContext, route route, node string) {
	if g.stats == nil {
		return
	}
	value, _ := ctx.Value(schemas.BifrostContextKeyNumberOfRetries).(int)
	if value <= 0 {
		return
	}
	g.stats.bifrostRetries.Add(uint64(value))
	slog.Info("bifrost retried upstream request", "node", node, "provider", route.Provider, "retries", value)
}

func (g *chatGateway) complete(parent context.Context, r route, data []byte, stream bool, frame func([]byte) error) ([]byte, error) {
	var body map[string]any
	if err := json.Unmarshal(data, &body); err != nil {
		return nil, err
	}
	req, err := bifrostChatRequest(r, body)
	if err != nil {
		return nil, err
	}
	ctx := schemas.NewBifrostContext(parent, schemas.NoDeadline)
	ctx.SetValue(schemas.BifrostContextKeyDirectKey, schemas.Key{
		ID:     "request",
		Name:   "request",
		Value:  *schemas.NewSecretVar(r.Key),
		Models: schemas.WhiteList{"*"},
		Weight: 1,
	})
	ctx.SetValue(schemas.BifrostContextKeyPassthroughExtraParams, true)
	defer g.noteRetries(ctx, r, req.Model)
	if stream {
		ch, bErr := g.client.ChatCompletionStreamRequest(ctx, req)
		if bErr != nil {
			return nil, mapBifrostError(bErr)
		}
		for {
			select {
			case <-parent.Done():
				return nil, parent.Err()
			case chunk, ok := <-ch:
				if !ok {
					return nil, nil
				}
				if chunk == nil {
					continue
				}
				if chunk.BifrostError != nil {
					return nil, mapBifrostError(chunk.BifrostError)
				}
				if chunk.BifrostChatResponse == nil {
					continue
				}
				raw, err := chatResponseWire(chunk.BifrostChatResponse)
				if err != nil {
					return nil, err
				}
				if frame != nil {
					if err := frame(raw); err != nil {
						return nil, err
					}
				}
			}
		}
	}
	resp, bErr := g.client.ChatCompletionRequest(ctx, req)
	if bErr != nil {
		return nil, mapBifrostError(bErr)
	}
	return chatResponseWire(resp)
}

func mapBifrostError(err *schemas.BifrostError) error {
	if err == nil {
		return errInvalidProviderResponse
	}
	if err.StatusCode != nil {
		return upstreamError{status: *err.StatusCode}
	}
	message := "upstream request failed"
	if err.Error != nil && err.Error.Message != "" {
		message = err.Error.Message
	}
	return errors.New(message)
}

func bifrostChatRequest(r route, body map[string]any) (*schemas.BifrostChatRequest, error) {
	provider := schemas.ModelProvider(r.Provider)
	if provider == "platform" {
		provider = platformProvider
	}
	model, _ := body["model"].(string)
	if model == "" {
		model = r.Model
	}
	rawMessages, _ := body["messages"].([]any)
	if len(rawMessages) == 0 {
		return nil, errors.New("missing messages")
	}
	input := make([]schemas.ChatMessage, 0, len(rawMessages))
	for _, item := range rawMessages {
		m, _ := item.(map[string]any)
		role, _ := m["role"].(string)
		text, _ := m["content"].(string)
		content := text
		input = append(input, schemas.ChatMessage{
			Role:    schemas.ChatMessageRole(role),
			Content: &schemas.ChatMessageContent{ContentStr: &content},
		})
	}
	params := &schemas.ChatParameters{}
	if temperature, ok := numberValue(body["temperature"]); ok {
		params.Temperature = floatPointer(temperature)
	}
	limit, hasLimit := numberValue(body["max_completion_tokens"])
	limitKey := "max_completion_tokens"
	if !hasLimit {
		limit, hasLimit = numberValue(body["max_tokens"])
		limitKey = "max_tokens"
	}
	custom := provider == platformProvider
	if !custom {
		for _, item := range providers {
			if item.ID == string(provider) && item.ID != "openai" && item.ID != "deepseek" && item.ID != "minimax" {
				custom = true
			}
		}
	}
	if hasLimit {
		value := int(limit)
		if custom {
			// Custom OpenAI-compatible providers do not pass through Bifrost's
			// built-in per-vendor field remapping; keep the wire spelling the
			// gateway used before.
			if params.ExtraParams == nil {
				params.ExtraParams = map[string]any{}
			}
			params.ExtraParams[limitKey] = value
		} else {
			params.MaxCompletionTokens = intPointer(value)
		}
	}
	if tools, ok := body["tools"].([]any); ok && len(tools) > 0 {
		raw, err := json.Marshal(tools)
		if err != nil {
			return nil, err
		}
		var parsed []schemas.ChatTool
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return nil, err
		}
		params.Tools = parsed
		if len(parsed) > 0 && parsed[0].Function != nil {
			if choice, ok := body["tool_choice"].(map[string]any); ok {
				if fn, ok := choice["function"].(map[string]any); ok {
					if name, _ := fn["name"].(string); name != "" {
						params.ToolChoice = &schemas.ChatToolChoice{
							ChatToolChoiceStruct: &schemas.ChatToolChoiceStruct{
								Type:     schemas.ChatToolChoiceTypeFunction,
								Function: &schemas.ChatToolChoiceFunction{Name: name},
							},
						}
					}
				}
			}
		}
		if params.ToolChoice == nil {
			if text, ok := body["tool_choice"].(string); ok && text != "" {
				value := text
				params.ToolChoice = &schemas.ChatToolChoice{ChatToolChoiceStr: &value}
			}
		}
	}
	if value, ok := body["parallel_tool_calls"].(bool); ok {
		params.ParallelToolCalls = boolPointer(value)
	}
	if opts, ok := body["stream_options"].(map[string]any); ok {
		if include, ok := opts["include_usage"].(bool); ok {
			params.StreamOptions = &schemas.ChatStreamOptions{IncludeUsage: boolPointer(include)}
		}
	}
	if store, ok := body["store"].(bool); ok {
		params.Store = boolPointer(store)
	}
	for key, value := range body {
		switch key {
		case "model", "messages", "temperature", "max_tokens", "max_completion_tokens",
			"tools", "tool_choice", "parallel_tool_calls", "stream_options", "store", "stream":
			continue
		}
		if params.ExtraParams == nil {
			params.ExtraParams = map[string]any{}
		}
		params.ExtraParams[key] = value
	}
	return &schemas.BifrostChatRequest{Provider: provider, Model: model, Input: input, Params: params}, nil
}

func chatResponseWire(resp *schemas.BifrostChatResponse) ([]byte, error) {
	if resp == nil {
		return nil, errInvalidProviderResponse
	}
	choices := make([]map[string]any, 0, len(resp.Choices))
	for _, choice := range resp.Choices {
		item := map[string]any{"index": choice.Index}
		if choice.FinishReason != nil {
			item["finish_reason"] = *choice.FinishReason
		} else {
			item["finish_reason"] = nil
		}
		if choice.ChatNonStreamResponseChoice != nil && choice.ChatNonStreamResponseChoice.Message != nil {
			message := map[string]any{"role": "assistant"}
			msg := choice.ChatNonStreamResponseChoice.Message
			if msg.Content != nil && msg.Content.ContentStr != nil {
				message["content"] = *msg.Content.ContentStr
			}
			if msg.ChatAssistantMessage != nil {
				if msg.Reasoning != nil {
					message["reasoning_content"] = *msg.Reasoning
				}
				if len(msg.ToolCalls) > 0 {
					calls := make([]map[string]any, 0, len(msg.ToolCalls))
					for _, call := range msg.ToolCalls {
						fn := call.Function
						name := ""
						if fn.Name != nil {
							name = *fn.Name
						}
						id := ""
						if call.ID != nil {
							id = *call.ID
						}
						calls = append(calls, map[string]any{
							"id":   id,
							"type": "function",
							"function": map[string]any{
								"name":      name,
								"arguments": fn.Arguments,
							},
						})
					}
					message["tool_calls"] = calls
				}
			}
			item["message"] = message
		}
		if choice.ChatStreamResponseChoice != nil && choice.ChatStreamResponseChoice.Delta != nil {
			delta := map[string]any{}
			d := choice.ChatStreamResponseChoice.Delta
			if d.Content != nil {
				delta["content"] = *d.Content
			}
			if d.Reasoning != nil {
				delta["reasoning_content"] = *d.Reasoning
			}
			if len(d.ToolCalls) > 0 {
				calls := make([]map[string]any, 0, len(d.ToolCalls))
				for _, call := range d.ToolCalls {
					fn := call.Function
					name := ""
					if fn.Name != nil {
						name = *fn.Name
					}
					calls = append(calls, map[string]any{
						"index": call.Index,
						"function": map[string]any{
							"name":      name,
							"arguments": fn.Arguments,
						},
					})
				}
				delta["tool_calls"] = calls
			}
			item["delta"] = delta
		}
		choices = append(choices, item)
	}
	wire := map[string]any{
		"id":      resp.ID,
		"model":   resp.Model,
		"created": resp.Created,
		"object":  resp.Object,
		"choices": choices,
	}
	if resp.Usage != nil && (resp.Usage.PromptTokens > 0 || resp.Usage.CompletionTokens > 0 || resp.Usage.Estimation != nil) {
		wire["usage"] = map[string]any{
			"prompt_tokens":     resp.Usage.PromptTokens,
			"completion_tokens": resp.Usage.CompletionTokens,
			"total_tokens":      resp.Usage.TotalTokens,
		}
	}
	return json.Marshal(wire)
}

func numberValue(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	}
	return 0, false
}

func floatPointer(v float64) *float64 { return &v }
func intPointer(v int) *int           { return &v }
func boolPointer(v bool) *bool        { return &v }
