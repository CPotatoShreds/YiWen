// Package workflow owns the frozen prompts and provider-independent node contracts.
package workflow

import (
	_ "embed"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

//go:embed nodes.json
var source []byte

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}
type Node struct {
	Messages    []Message `json:"messages"`
	MaxTokens   *int      `json:"max_tokens"`
	Temperature *float64  `json:"temperature"`
	Tool        *struct {
		Type     string `json:"type"`
		Function struct {
			Name        string          `json:"name"`
			Description string          `json:"description,omitempty"`
			Parameters  json.RawMessage `json:"parameters"`
		} `json:"function"`
	} `json:"tool"`
}

var nodes map[string]Node
var slot = regexp.MustCompile(`\{\{|\}\}|\{[a-z_]+\}`)

func init() {
	if err := json.Unmarshal(source, &nodes); err != nil {
		panic(err)
	}
}

func Render(name string, vars map[string]string) (map[string]any, error) {
	node, ok := nodes[strings.TrimSuffix(name, "_owned")]
	if !ok {
		return nil, errors.New("unknown model node")
	}
	var messages []Message
	for _, m := range node.Messages {
		missing := false
		m.Content = slot.ReplaceAllStringFunc(m.Content, func(key string) string {
			if key == "{{" || key == "}}" {
				return key[:1]
			}
			v, ok := vars[key[1:len(key)-1]]
			if !ok {
				missing = true
			}
			return v
		})
		if missing {
			return nil, errors.New("missing prompt input")
		}
		messages = append(messages, m)
	}
	body := map[string]any{"messages": messages, "stream": node.Tool == nil}
	if node.MaxTokens != nil {
		body["max_tokens"] = *node.MaxTokens
	}
	if node.Temperature != nil {
		body["temperature"] = *node.Temperature
	}
	if node.Tool != nil {
		body["tools"] = []any{node.Tool}
		body["tool_choice"] = map[string]any{"type": "function", "function": map[string]string{"name": node.Tool.Function.Name}}
		body["parallel_tool_calls"] = false
	}
	return body, nil
}

func Extract(name string, data []byte) (json.RawMessage, error) {
	node := nodes[strings.TrimSuffix(name, "_owned")]
	if node.Tool == nil {
		return data, nil
	}
	var wire struct {
		Choices []struct {
			Message struct {
				Tools []struct {
					Function struct{ Name, Arguments string }
				} `json:"tool_calls"`
			}
		}
	}
	if json.Unmarshal(data, &wire) != nil || len(wire.Choices) == 0 || len(wire.Choices[0].Message.Tools) == 0 {
		return nil, errors.New("missing tool result")
	}
	f := wire.Choices[0].Message.Tools[0].Function
	if f.Name != node.Tool.Function.Name || !json.Valid([]byte(f.Arguments)) || !strings.HasPrefix(strings.TrimSpace(f.Arguments), "{") {
		return nil, errors.New("invalid tool result")
	}
	return []byte(f.Arguments), nil
}
