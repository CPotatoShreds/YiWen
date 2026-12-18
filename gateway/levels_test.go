package main

import "testing"

func TestValidLevelAllowsEmptyRules(t *testing.T) {
	level := object{
		"name": "林间试术", "subtitle": "", "introduction": "", "background": "山道",
		"rules": []any{}, "victory_condition": "达成",
		"judgement_rules": []any{}, "character_name": "悍匪", "character_bio": "", "guidance": "",
		"abilities": []any{object{"name": "隐术", "effect": "旧答案", "detail": ""}},
	}
	if !validLevel(level) {
		t.Fatal("empty rules and judgement rules should be accepted")
	}
	level["rules"] = []any{"独自面对"}
	level["judgement_rules"] = []any{"补充判定"}
	if !validLevel(level) {
		t.Fatal("non-empty rules should be accepted")
	}
	level["rules"] = []any{" "}
	if validLevel(level) {
		t.Fatal("blank rule entry should be rejected")
	}
}
