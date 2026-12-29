package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"ynfight/gateway/internal/workflow"
)

func testStructuredBody() map[string]json.RawMessage {
	return map[string]json.RawMessage{
		"messages": json.RawMessage(`[{"role":"user","content":"ok"}]`),
		"stream":   json.RawMessage("false"),
		"output":   json.RawMessage(`{"name":"Probe","schema":{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}}`),
	}
}

func TestStructuredFormatRouting(t *testing.T) {
	body, err := wireRequest(testStructuredBody(), route{Provider: "platform", Model: "qwen3.7-flash"})
	if err != nil {
		t.Fatal(err)
	}
	var format struct {
		Type       string `json:"type"`
		JSONSchema struct {
			Name   string         `json:"name"`
			Strict bool           `json:"strict"`
			Schema map[string]any `json:"schema"`
		} `json:"json_schema"`
	}
	if err = json.Unmarshal(body["response_format"], &format); err != nil {
		t.Fatal(err)
	}
	if format.Type != "json_schema" || format.JSONSchema.Name != "Probe" || !format.JSONSchema.Strict || format.JSONSchema.Schema["type"] != "object" {
		t.Fatalf("response_format: %s", body["response_format"])
	}
	if body["tools"] != nil || body["tool_choice"] != nil || body["output"] != nil {
		t.Fatalf("json_schema must not carry tool fields: %v", body)
	}

	body, err = wireRequest(testStructuredBody(), route{Provider: "deepseek", Model: "deepseek-flash"})
	if err != nil {
		t.Fatal(err)
	}
	if body["response_format"] != nil || body["tools"] == nil || body["tool_choice"] == nil {
		t.Fatalf("default tool format: %v", body)
	}
}

func TestBifrostSendsJSONSchemaAndExtractsContent(t *testing.T) {
	var captured map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Errorf("decode request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"x","object":"chat.completion","model":"qwen3.7-flash","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"{\"cracked\":true}"}}],"usage":{"prompt_tokens":10,"completion_tokens":4}}`)
	}))
	defer upstream.Close()
	cfg := configuration{
		PlatformURL: upstream.URL + "/v1", PlatformKey: "platform-key", Model: "qwen3.7-flash",
		Multipliers: map[string]int64{"qwen3.7-flash": multiplierScale},
	}
	g, err := newChatGateway(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	r := route{Source: "platform", Provider: "platform", Model: "qwen3.7-flash", URL: cfg.PlatformURL, Key: cfg.PlatformKey}
	body, err := wireRequest(testStructuredBody(), r)
	if err != nil {
		t.Fatal(err)
	}
	data, _, err := normalizedRequest(body, r, false, false)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := g.complete(t.Context(), r, data, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	format, _ := captured["response_format"].(map[string]any)
	schema, _ := format["json_schema"].(map[string]any)
	if format["type"] != "json_schema" || schema["strict"] != true || captured["tools"] != nil {
		t.Fatalf("upstream body: %v", captured)
	}
	extracted, err := workflow.Extract("guess_verify", raw)
	if err != nil || string(extracted) != `{"cracked":true}` {
		t.Fatalf("extract: %q %v", extracted, err)
	}
}
