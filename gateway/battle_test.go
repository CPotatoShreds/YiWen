package main

import "testing"

func TestBuildQuestionsAssignsKeys(t *testing.T) {
	drafts := []questionDraft{
		{Instructions: "谁先出手？", Options: []string{"挑战者先手", "刻印先手"}},
		{Instructions: "诅咒是否生效？", Options: []string{"生效", "未生效"}},
	}
	qs, ok := buildQuestions(drafts)
	if !ok || len(qs) != 2 {
		t.Fatalf("buildQuestions: ok=%v len=%d", ok, len(qs))
	}
	if qs[0].Key != "q1" || qs[1].Key != "q2" {
		t.Fatalf("keys = %q, %q", qs[0].Key, qs[1].Key)
	}
	if qs[0].Options["o1"] != "挑战者先手" || qs[0].Options["o2"] != "刻印先手" {
		t.Fatalf("options = %#v", qs[0].Options)
	}
	for _, bad := range []questionDraft{
		{Instructions: "只有一项", Options: []string{"唯一"}},
		{Instructions: "空分支", Options: []string{"有效", "   "}},
		{Instructions: "待定分支", Options: []string{"有效", "无法确定"}},
		{Instructions: "", Options: []string{"甲", "乙"}},
	} {
		if _, ok := buildQuestions([]questionDraft{bad}); ok {
			t.Fatalf("accepted invalid draft: %#v", bad)
		}
	}
}
