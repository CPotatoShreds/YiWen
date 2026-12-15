package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type question struct {
	Key          string            `json:"key"`
	Conflict     string            `json:"conflict"`
	Instructions string            `json:"instructions"`
	Options      map[string]string `json:"options"`
}
type skeleton struct {
	Outcome    string   `json:"outcome"`
	Reason     string   `json:"reason"`
	Outline    []string `json:"outline"`
	Challenger []string `json:"challenger_outline"`
	Guardian   []string `json:"guardian_outline"`
}

func (b skeleton) valid() bool {
	if (b.Outcome != "achieved" && b.Outcome != "failed") || b.Reason == "" {
		return false
	}
	for _, lines := range [][]string{b.Outline, b.Challenger, b.Guardian} {
		if len(lines) < 3 || len(lines) > 6 {
			return false
		}
	}
	return true
}
func strategyOf(c object) string {
	for _, m := range list(c, "messages") {
		if m["role"] == "challenger" {
			return str(m, "text")
		}
	}
	return ""
}

func battleContext(c object) string {
	scene, player, foe := obj(c, "scenario_snapshot"), obj(c, "challenger_snapshot"), obj(c, "roster_snapshot")
	rules := func(key, fallback string) string {
		var entries []string
		for _, v := range values(scene[key]) {
			entries = append(entries, "- "+fmt.Sprint(v))
		}
		if len(entries) == 0 {
			return fallback
		}
		return strings.Join(entries, "\n")
	}
	side := func(name string, actor object, action string) string {
		lines := []string{"【" + name + "】", "角色：" + str(actor, "character_name"), "简介：" + str(actor, "character_bio"), "奇术："}
		arts := list(actor, "abilities")
		for i, a := range arts {
			lines = append(lines, fmt.Sprintf("%d. %s｜%s", i+1, str(a, "name"), str(a, "effect")))
			if d := strings.TrimSpace(str(a, "detail")); d != "" {
				lines = append(lines, "   详细解释："+d)
			}
		}
		if len(arts) == 0 {
			lines = append(lines, "（无奇术）")
		}
		if action == "" {
			action = "（未填写）"
		}
		return strings.Join(append(lines, name+"策略："+action), "\n")
	}
	strategy, name := strategyOf(c), str(player, "character_name")
	action := "挑战者奇人“" + name + "”执行行动意图：\n“" + strategy + "”"
	if strings.TrimSpace(strategy) == "" {
		action = "挑战者奇人“" + name + "”未填写策略；请按其实力与胜利目标推演最直接的行动。"
	}
	return strings.Join([]string{"【卷】" + str(scene, "name"), "【开场】\n" + str(scene, "background"), "【最高优先级规则】\n" + rules("rules", "（无额外规则）"), "【挑战者胜利条件】\n" + str(scene, "victory_condition"), "【胜利条件补充判定】\n" + rules("judgement_rules", "（无补充判定）"), side("挑战者", player, action), side("刻印", foe, str(foe, "guidance"))}, "\n\n")
}

var optionKey = regexp.MustCompile(`^[a-z][a-z0-9_]{1,40}$`)
var undetermined = regexp.MustCompile(`(?i)不确定|待定|未定|无法确定|无法判定|无法判断|需裁定|待裁定|视情况|unknown|uncertain|tbd`)

func validQuestions(qs []question) bool {
	seen := map[string]bool{}
	for _, q := range qs {
		if seen[q.Key] || !optionKey.MatchString(q.Key) || q.Instructions == "" || q.Conflict == "" || len(q.Options) < 2 {
			return false
		}
		seen[q.Key] = true
		for k, v := range q.Options {
			if !optionKey.MatchString(k) || strings.TrimSpace(v) == "" || undetermined.MatchString(k+" "+v) {
				return false
			}
		}
	}
	return len(qs) > 0
}
func choose(q question, a object) (string, any) {
	if a["type"] != "choice" {
		return "", nil
	}
	key := str(a, "choice")
	var confidence any
	best := -1.0
	for k, v := range obj(a, "probabilities") {
		n, ok := v.(float64)
		if !ok || n < 0 || n > 1 {
			return "", nil
		}
		if n > best || n == best && k < key {
			best = n
			key = k
			confidence = n
		}
	}
	if _, ok := q.Options[key]; !ok {
		return "", nil
	}
	return key, confidence
}

func (s *server) adjudicate(ctx context.Context, j job, c object) (object, []acceptedAttempt, error) {
	state := battleContext(c)
	var qs struct{ Questions []question }
	a, err := s.model(ctx, j, "scenario_pre_deduction", "questions", map[string]string{"battle_context": state}, nil, &qs)
	header := "【预推演分支终审｜推演必须照做】"
	output := object{"strategy": strategyOf(c), "questions": []question{}, "results": []object{}, "answers": object{}, "unresolved": []string{}, "source": "pre_deduction_failed", "model": nil, "fallback_model": nil, "rendered": header + "\n（本次未生成预推演分支；推演仅按卷面规则与原文写骨架。）"}
	if failureReason(err) != "" || errors.Is(err, errExecutionPending) || ctx.Err() != nil {
		return nil, nil, err
	}
	if err != nil || !validQuestions(qs.Questions) {
		return output, nil, nil
	}
	output["questions"] = qs.Questions
	output["source"] = "decision_unavailable"
	accepted := []acceptedAttempt{a}
	results := make([]object, len(qs.Questions))
	for i, q := range qs.Questions {
		results[i] = object{"key": q.Key, "conflict": q.Conflict, "instructions": q.Instructions, "options": q.Options, "decision": nil, "branch": nil, "confidence": nil, "resolved_by": "unresolved", "raw": nil}
	}
	for _, role := range []string{"primary", "challenger"} {
		batch := object{}
		for i, q := range qs.Questions {
			if results[i]["decision"] == nil {
				batch[q.Key] = object{"type": "choice", "instructions": q.Instructions, "criteria": q.Options}
			}
		}
		if len(batch) == 0 {
			break
		}
		label, field := "jev", "model"
		if role == "challenger" {
			label, field = "liquid", "fallback_model"
		}
		attempt := acceptedAttempt{Node: "scenario_" + label + "_decision", Step: role}
		raw, e := s.request(ctx, j, attempt, object{"state": state, "questions": batch}, role, nil)
		if failureReason(e) != "" || errors.Is(e, errExecutionPending) || ctx.Err() != nil {
			return nil, nil, e
		}
		if errors.Is(e, errUnknown) {
			break
		}
		var resp object
		if e != nil || json.Unmarshal(raw, &resp) != nil || str(resp, "model") == "" || resp["answers"] == nil {
			continue
		}
		output[field] = resp["model"]
		output["source"] = "jev"
		if label == "liquid" {
			output["source"] = "jev+liquid"
		}
		resolved := false
		for i, q := range qs.Questions {
			if batch[q.Key] == nil {
				continue
			}
			answer := obj(obj(resp, "answers"), q.Key)
			if len(answer) == 0 {
				continue
			}
			results[i]["raw"] = answer
			obj(output, "answers")[q.Key] = answer
			if key, prob := choose(q, answer); key != "" {
				resolved = true
				results[i]["decision"] = key
				results[i]["branch"] = q.Options[key]
				results[i]["confidence"] = prob
				results[i]["resolved_by"] = label
			}
		}
		if resolved {
			accepted = append(accepted, attempt)
		}
	}
	lines := []string{header}
	unresolved := []string{}
	missing := []string{}
	for _, v := range results {
		if v["decision"] == nil {
			unresolved = append(unresolved, str(v, "key"))
			missing = append(missing, "- "+str(v, "instructions")+" → 推演不得将其作为胜负依据")
			continue
		}
		conf := "n/a"
		if n, ok := v["confidence"].(float64); ok {
			conf = fmt.Sprintf("%.2f", n)
		}
		lines = append(lines, fmt.Sprintf("%d. %s → %s：%s（置信 %s，%s）", len(lines), v["instructions"], v["decision"], v["branch"], conf, v["resolved_by"]))
	}
	if len(missing) > 0 {
		lines = append(append(lines, "【未决】"), missing...)
	}
	output["results"] = results
	output["unresolved"] = unresolved
	output["rendered"] = strings.Join(lines, "\n")
	return output, accepted, nil
}

func outline(lines []string) string {
	out := make([]string, len(lines))
	for i, v := range lines {
		out[i] = fmt.Sprintf("%d. %s", i+1, v)
	}
	return strings.Join(out, "\n")
}

// Preserve the field order and separators of the Python prompt's JSON input.
func quoted(v any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return strings.TrimSuffix(buf.String(), "\n")
}
func ordered(o object, keys ...string) string {
	fields := []string{}
	for _, k := range keys {
		v := o[k]
		raw := quoted(v)
		if k == "abilities" || k == "rules" || k == "judgement_rules" {
			parts := []string{}
			for _, x := range values(v) {
				if art, ok := x.(object); ok {
					parts = append(parts, ordered(art, "name", "effect", "detail"))
				} else {
					parts = append(parts, quoted(x))
				}
			}
			raw = "[" + strings.Join(parts, ", ") + "]"
		}
		fields = append(fields, quoted(k)+": "+raw)
	}
	return "{" + strings.Join(fields, ", ") + "}"
}
func narrationArgs(c object, adj object, b skeleton, side string) map[string]string {
	if side == "global" {
		label := "挑战者未达成"
		if b.Outcome == "achieved" {
			label = "挑战者达成"
		}
		return map[string]string{"battle_context": battleContext(c), "adjudication": str(adj, "rendered"), "skeleton": "结果：" + label + "\n关键：" + b.Reason + "\n主战斗大纲：\n" + outline(b.Outline)}
	}
	p, r := obj(c, "challenger_snapshot"), obj(c, "roster_snapshot")
	self, other, lines := p, r, b.Challenger
	if side == "guardian" {
		self, other, lines = r, p, b.Guardian
	}
	keys := []string{"character_name", "character_bio"}
	if self["character_id"] != nil {
		keys = append([]string{"character_id"}, keys...)
	}
	if self["guidance"] != nil {
		keys = append(keys, "guidance")
	}
	info := `{"scenario": ` + ordered(obj(c, "scenario_snapshot"), "name", "subtitle", "introduction", "background", "victory_condition", "rules", "judgement_rules") + `, "self": ` + ordered(self, append(keys, "abilities")...) + `, "opponent_public": ` + ordered(other, "character_name", "character_bio") + "}"
	text := outline(lines)
	names := []string{}
	for _, a := range list(other, "abilities") {
		if n := str(a, "name"); utf8.RuneCountInString(n) >= 2 {
			names = append(names, n)
		}
	}
	sort.SliceStable(names, func(i, j int) bool { return utf8.RuneCountInString(names[i]) > utf8.RuneCountInString(names[j]) })
	for _, n := range names {
		text = strings.ReplaceAll(text, n, "对方的奇术")
	}
	return map[string]string{"challenger_name": str(p, "character_name"), "guardian_name": str(r, "character_name"), "info": info, "outline": strings.TrimSpace(text), "repair": ""}
}

var lanes = []string{"challenger", "guardian", "global"}
var laneField = map[string]string{"challenger": "challenger_text", "guardian": "guardian_text", "global": "omniscient"}

func deliveredNarration(c object, user int64) bool {
	for _, message := range list(c, "messages") {
		if message["role"] != "views" {
			continue
		}
		turn := visibleTurn(message, viewSide(c, user), c["unlocked"] == true)
		if str(turn, "challenger_text") != "" || str(turn, "guardian_text") != "" || str(turn, "omniscient") != "" {
			return true
		}
	}
	return false
}

func (s *server) failBattle(ctx context.Context, j job, cause error) error {
	j.FailureReason = failureReason(cause)
	err := s.checkpoint(ctx, j, nil, "failed", func(tx pgx.Tx) error {
		_, e := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET status='failed',finished_at=now(),
			derived=CASE WHEN $2='' THEN derived ELSE
				(coalesce(derived::jsonb,'{}')||jsonb_build_object('failure_reason',$2::text))::json END
			WHERE id=$1 AND status='resolving'`, j.Target, j.FailureReason)
		return e
	})
	if err == nil {
		s.terminal(ctx, j.Target, "failed")
	}
	return err
}

func (s *server) narrate(ctx context.Context, j job, c, adj object, b skeleton, lane string, repair bool) (string, acceptedAttempt, error) {
	node, step := "scenario_narration_"+lane, lane
	if repair {
		step = "repair:" + lane
	} else if lane != "global" && c["self"] == true {
		node += "_owned"
	}
	var text string
	var push func(string)
	if !repair && (lane != "global" || c["unlocked"] == true) {
		push = s.sender(ctx, j, lane)
	}
	var delta func(string)
	if lane == "global" {
		delta = push
	}
	a, e := s.model(ctx, j, node, step, narrationArgs(c, adj, b, lane), delta, &text)
	text = strings.TrimSpace(text)
	if e == nil && text == "" {
		e = errors.New("empty narration")
	}
	if push != nil {
		if e != nil {
			s.sender(ctx, j, lane)
		} else if lane != "global" {
			push(text)
		}
	}
	return text, a, e
}

func (s *server) battle(ctx context.Context, j job) error {
	// Two initial decisions, one attempt per view plus repair, and the
	// permitted personal-route fallbacks account for the longest path.
	j.ForecastCalls = 12
	c, err := loadBattle(ctx, s.store.db, j.Target)
	if err != nil {
		return err
	}
	if c["status"] == "won" || c["status"] == "lost" {
		return s.repair(ctx, j, c)
	}
	adj := obj(c, "adjudication_json")
	if len(adj) == 0 {
		var a []acceptedAttempt
		adj, a, err = s.adjudicate(ctx, j, c)
		if failureReason(err) != "" {
			return s.failBattle(ctx, j, err)
		}
		if err != nil {
			return err
		}
		err = s.checkpoint(ctx, j, a, "", func(tx pgx.Tx) error {
			_, e := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET adjudication_json=$2 WHERE id=$1", j.Target, adj)
			return e
		})
		if err != nil {
			return err
		}
	}
	var b skeleton
	if c["deduction_json"] == nil {
		a, e := s.model(ctx, j, "scenario_battle_skeleton", "skeleton", map[string]string{"battle_context": battleContext(c), "adjudication": str(adj, "rendered")}, nil, &b)
		if errors.Is(e, errExecutionPending) || ctx.Err() != nil {
			return e
		}
		if e != nil || !b.valid() {
			return s.failBattle(ctx, j, e)
		}
		err = s.checkpoint(ctx, j, []acceptedAttempt{a}, "", func(tx pgx.Tx) error {
			_, e := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET deduction_json=$2 WHERE id=$1", j.Target, b)
			return e
		})
		if err != nil {
			return err
		}
	} else if err = json.Unmarshal([]byte(quoted(c["deduction_json"])), &b); err != nil {
		return err
	}
	var wg sync.WaitGroup
	type result struct {
		side, text string
		a          acceptedAttempt
		err        error
	}
	ch := make(chan result, len(lanes))
	for _, lane := range lanes {
		wg.Go(func() { text, a, e := s.narrate(ctx, j, c, adj, b, lane, false); ch <- result{lane, text, a, e} })
	}
	wg.Wait()
	close(ch)
	turn := object{"role": "views", "created_at": timestamp(), "achieved": b.Outcome == "achieved"}
	status := object{}
	accepted := []acceptedAttempt{}
	final := "done"
	for v := range ch {
		if failureReason(v.err) != "" {
			return s.failBattle(ctx, j, v.err)
		}
		if errors.Is(v.err, errExecutionPending) || ctx.Err() != nil {
			return v.err
		}
		state := "ready"
		if v.err != nil {
			state = "retrying"
			if errors.Is(v.err, errUnknown) {
				state = "unavailable"
			} else {
				final = ""
			}
			v.text = ""
		} else {
			accepted = append(accepted, v.a)
		}
		status[v.side] = state
		turn[laneField[v.side]] = v.text
	}
	won := b.Outcome == "achieved"
	outcome := "lost"
	if won {
		outcome = "won"
	}
	err = s.checkpoint(ctx, j, accepted, final, func(tx pgx.Tx) error {
		roster := str(c, "roster_id")
		if c["is_trial"] != true {
			if _, e := progress(ctx, tx, roster, j.User); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `UPDATE scenario_roster_progress SET guess_credits=guess_credits+3,updated_at=now(),
 first_victory_challenges=CASE WHEN $3 THEN coalesce(first_victory_challenges,attempts) ELSE first_victory_challenges END WHERE roster_id=$1 AND challenger_id=$2`, roster, j.User, won)
			if e != nil {
				return e
			}
			if won && c["owner_id"] != nil {
				if _, e = tx.Exec(ctx, "SELECT id FROM scenario_rosters WHERE id=$1 FOR UPDATE", roster); e != nil {
					return e
				}
				_, e = tx.Exec(ctx, `UPDATE scenario_rosters SET (first_victory_avg_challenges,completed_count)=(SELECT avg(first_victory_challenges),count(first_victory_challenges) FROM scenario_roster_progress WHERE roster_id=$1) WHERE id=$1`, roster)
				if e != nil {
					return e
				}
			}
		}
		tag, e := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET status=$2,won=$3,finished_at=now(),messages=$4,derived=$5 WHERE id=$1 AND status='resolving'`, j.Target, outcome, won, append(list(c, "messages"), turn), object{"achieved": won, "narration_status": status})
		if e == nil && tag.RowsAffected() != 1 {
			return errors.New("stale battle")
		}
		return e
	})
	if err != nil {
		return err
	}
	s.terminal(ctx, j.Target, outcome)
	if final == "" {
		return s.battle(ctx, j)
	}
	return nil
}

func (s *server) repair(ctx context.Context, j job, c object) error {
	var b skeleton
	if err := json.Unmarshal([]byte(quoted(c["deduction_json"])), &b); err != nil {
		return err
	}
	states := obj(obj(c, "derived"), "narration_status")
	turns := list(c, "messages")
	var accepted []acceptedAttempt
	for _, lane := range lanes {
		if states[lane] != "retrying" {
			continue
		}
		text, a, err := s.narrate(ctx, j, c, obj(c, "adjudication_json"), b, lane, true)
		if errors.Is(err, errExecutionPending) || ctx.Err() != nil {
			return err
		}
		if err != nil {
			states[lane] = "unavailable"
			continue
		}
		states[lane] = "ready"
		accepted = append(accepted, a)
		for _, t := range turns {
			if t["role"] == "views" {
				t[laneField[lane]] = text
			}
		}
	}
	return s.checkpoint(ctx, j, accepted, "done", func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET derived=$2,messages=$3 WHERE id=$1", j.Target, c["derived"], turns)
		return err
	})
}
