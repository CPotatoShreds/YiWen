package workflow

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

func TestFrozenTemplates(t *testing.T) {
	data, err := os.ReadFile("testdata/prompts.json")
	if err != nil {
		t.Fatal(err)
	}
	var checks map[string]struct {
		Inputs             map[string]string
		Original, Rendered []string
	}
	if err = json.Unmarshal(data, &checks); err != nil {
		t.Fatal(err)
	}
	if len(checks) != len(nodes) {
		t.Fatal("node count changed")
	}
	for name, check := range checks {
		b, err := Render(name, check.Inputs)
		if err != nil {
			t.Fatal(err)
		}
		msgs := b.Messages
		if len(msgs) != len(check.Original) {
			t.Fatal(name)
		}
		for i, m := range msgs {
			if fmt.Sprintf("%x", sha256.Sum256([]byte(nodes[name].Messages[i].Content))) != check.Original[i] || fmt.Sprintf("%x", sha256.Sum256([]byte(m.Content))) != check.Rendered[i] {
				t.Errorf("%s message %d differs from Python", name, i)
			}
		}
	}
}

func TestExtractStructuredResultFormats(t *testing.T) {
	payload := `{"outcome":"failed","reason":"r","outline":["a","b","c"],"challenger_outline":["a","b","c"],"guardian_outline":["a","b","c"]}`
	toolWire, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]any{
		"content":    "",
		"tool_calls": []any{map[string]any{"function": map[string]any{"name": "BattleSkeleton", "arguments": payload}}},
	}}}})
	contentWire, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": payload}}}})
	for name, wire := range map[string][]byte{"tool": toolWire, "content": contentWire} {
		got, err := Extract("scenario_battle_skeleton", wire)
		if err != nil || string(got) != payload {
			t.Fatalf("%s: %q %v", name, got, err)
		}
	}
	broken, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": payload + "}"}}}})
	if _, err := Extract("scenario_battle_skeleton", broken); err == nil {
		t.Fatal("trailing brace must be rejected")
	}
}
