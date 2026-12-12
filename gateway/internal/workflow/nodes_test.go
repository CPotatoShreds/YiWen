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
		msgs := b["messages"].([]Message)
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
