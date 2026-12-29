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

// Output declares the structured JSON object a node must return. The transport
// layer decides whether it travels as a forced tool call or response_format.
type Output struct {
	Name   string          `json:"name"`
	Schema json.RawMessage `json:"schema"`
}

type Request struct {
	Messages    []Message `json:"messages"`
	MaxTokens   *int      `json:"max_tokens,omitempty"`
	Temperature *float64  `json:"temperature,omitempty"`
	Stream      bool      `json:"stream"`
	Output      *Output   `json:"output,omitempty"`
}

var nodes map[string]Node
var slot = regexp.MustCompile(`\{\{|\}\}|\{[a-z_]+\}`)

func init() {
	if err := json.Unmarshal(source, &nodes); err != nil {
		panic(err)
	}
}

func Render(name string, vars map[string]string) (Request, error) {
	node, ok := nodes[name]
	if !ok {
		return Request{}, errors.New("unknown model node")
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
			return Request{}, errors.New("missing prompt input")
		}
		messages = append(messages, m)
	}
	request := Request{Messages: messages, MaxTokens: node.MaxTokens, Temperature: node.Temperature, Stream: node.Tool == nil}
	if node.Tool != nil {
		request.Output = &Output{Name: node.Tool.Function.Name, Schema: node.Tool.Function.Parameters}
	}
	return request, nil
}

func validObject(text string) bool {
	trimmed := strings.TrimSpace(text)
	return json.Valid([]byte(trimmed)) && strings.HasPrefix(trimmed, "{")
}

func Extract(name string, data []byte) (json.RawMessage, error) {
	node := nodes[name]
	if node.Tool == nil {
		return data, nil
	}
	var wire struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
				Tools   []struct {
					Function struct{ Name, Arguments string }
				} `json:"tool_calls"`
			}
		}
	}
	if json.Unmarshal(data, &wire) != nil || len(wire.Choices) == 0 {
		return nil, errors.New("missing tool result")
	}
	message := wire.Choices[0].Message
	if len(message.Tools) > 0 {
		f := message.Tools[0].Function
		if f.Name != node.Tool.Function.Name || !validObject(f.Arguments) {
			return nil, errors.New("invalid tool result")
		}
		return json.RawMessage(strings.TrimSpace(f.Arguments)), nil
	}
	if validObject(message.Content) {
		return json.RawMessage(strings.TrimSpace(message.Content)), nil
	}
	return nil, errors.New("missing structured result")
}
