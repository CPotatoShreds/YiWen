package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestBifrostPlatformChatRetriesAndShapesRequest(t *testing.T) {
	var calls atomic.Int32
	var captured map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer platform-key" {
			t.Errorf("authorization = %q", got)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode request: %v", err)
		}
		if n == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			fmt.Fprint(w, `{"error":{"message":"busy","type":"rate_limit_error"}}`)
			return
		}
		captured = body
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"x","object":"chat.completion","model":"test-model","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}`)
	}))
	defer upstream.Close()
	cfg := configuration{
		PlatformURL: upstream.URL + "/v1", PlatformKey: "platform-key", Model: "test-model",
		Multipliers: map[string]int64{"test-model": multiplierScale},
	}
	g, err := newChatGateway(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	r := route{Source: "platform", Provider: "platform", Model: "test-model", URL: cfg.PlatformURL, Key: cfg.PlatformKey}
	data := []byte(`{"model":"test-model","messages":[{"role":"system","content":"s"},{"role":"user","content":"u"}],"max_tokens":32,"temperature":0,"tools":[{"type":"function","function":{"name":"probe","description":"","parameters":{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}}}],"tool_choice":{"type":"function","function":{"name":"probe"}},"parallel_tool_calls":false,"thinking":{"type":"disabled"}}`)
	raw, err := g.complete(t.Context(), r, data, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected bifrost retry, calls=%d", calls.Load())
	}
	var wire struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil || len(wire.Choices) == 0 || wire.Choices[0].Message.Content != "ok" {
		t.Fatalf("wire response: %s %v", raw, err)
	}
	if captured["max_tokens"] != float64(32) || captured["max_completion_tokens"] != nil {
		t.Fatalf("custom provider max token field: %#v", captured)
	}
	if captured["thinking"] == nil {
		t.Fatalf("extra param thinking missing: %#v", captured)
	}
	if tc, ok := captured["tool_choice"].(map[string]any); !ok || tc["type"] != "function" {
		t.Fatalf("tool_choice shape: %#v", captured["tool_choice"])
	}
}

func TestBifrostPlatformStreamsFrames(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"你\"},\"finish_reason\":null}]}\n\n")
		fmt.Fprint(w, "data: {\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}\n\n")
		fmt.Fprint(w, "data: {\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"model\":\"test-model\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":2,\"total_tokens\":6}}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	cfg := configuration{PlatformURL: upstream.URL + "/v1", PlatformKey: "platform-key", Model: "test-model", Multipliers: map[string]int64{"test-model": multiplierScale}}
	g, err := newChatGateway(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	r := route{Source: "platform", Provider: "platform", Model: "test-model", URL: cfg.PlatformURL, Key: cfg.PlatformKey}
	data := []byte(`{"model":"test-model","stream":true,"messages":[{"role":"user","content":"hi"}],"max_tokens":32,"stream_options":{"include_usage":true}}`)
	var text strings.Builder
	var measured usage
	_, err = g.complete(t.Context(), r, data, true, func(frame []byte) error {
		if u, _, _ := wireUsage(frame); u.Known {
			measured = u
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(frame, &chunk); err != nil {
			return err
		}
		for _, c := range chunk.Choices {
			text.WriteString(c.Delta.Content)
		}
		return nil
	})
	if err != nil || text.String() != "你好" || !measured.Known || measured.Input != 4 || measured.Output != 2 {
		t.Fatalf("stream=%q measured=%+v err=%v", text.String(), measured, err)
	}
}
