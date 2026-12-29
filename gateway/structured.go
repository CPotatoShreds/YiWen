package main

import (
	"encoding/json"
	"errors"
	"strings"

	"ynfight/gateway/internal/workflow"
)

type structuredMode int

const (
	structuredToolCall structuredMode = iota
	structuredJSONSchema
)

type structuredFormat struct {
	mode   structuredMode
	strict bool
}

// Transport-layer routing table for structured node output. The workflow
// package only declares a schema and never knows which wire format a model
// receives. Unlisted models keep the forced tool-call format.
var structuredFormats = map[string]structuredFormat{
	"qwen3.7-flash": {mode: structuredJSONSchema, strict: true},
}

func structuredFormatFor(r route) structuredFormat {
	if format, ok := structuredFormats[strings.TrimPrefix(r.Model, "cn:")]; ok {
		return format
	}
	return structuredFormat{mode: structuredToolCall}
}

// wireRequest turns a provider-neutral structured output declaration into the
// wire fields for the routed model. Requests without output are unchanged.
func wireRequest(body map[string]json.RawMessage, r route) (map[string]json.RawMessage, error) {
	raw, ok := body["output"]
	if !ok {
		return body, nil
	}
	var output workflow.Output
	if err := json.Unmarshal(raw, &output); err != nil || output.Name == "" || len(output.Schema) == 0 {
		return nil, errors.New("invalid structured output")
	}
	delete(body, "output")
	format := structuredFormatFor(r)
	if format.mode == structuredJSONSchema {
		encoded, err := json.Marshal(map[string]any{
			"type": "json_schema",
			"json_schema": map[string]any{
				"name":   output.Name,
				"strict": format.strict,
				"schema": output.Schema,
			},
		})
		if err != nil {
			return nil, err
		}
		body["response_format"] = encoded
		return body, nil
	}
	tools, err := json.Marshal([]any{map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":       output.Name,
			"parameters": output.Schema,
		},
	}})
	if err != nil {
		return nil, err
	}
	choice, err := json.Marshal(map[string]any{
		"type":     "function",
		"function": map[string]string{"name": output.Name},
	})
	if err != nil {
		return nil, err
	}
	body["tools"] = tools
	body["tool_choice"] = choice
	body["parallel_tool_calls"] = json.RawMessage("false")
	return body, nil
}
