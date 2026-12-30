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
	Instructions string            `json:"instructions"`
	Options      map[string]string `json:"options"`
}
type questionDraft struct {
	Instructions string   `json:"instructions"`
	Options      []string `json:"options"`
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

var undetermined = regexp.MustCompile(`(?i)不确定|待定|未定|无法确定|无法判定|无法判断|需裁定|待裁定|视情况|unknown|uncertain|tbd`)

func buildQuestions(drafts []questionDraft) ([]question, bool) {
	if len(drafts) == 0 {
		return nil, false
	}
	qs := make([]question, 0, len(drafts))
	for i, draft := range drafts {
		if draft.Instructions == "" || len(draft.Options) < 2 {
			return nil, false
		}
		options := make(map[string]string, len(draft.Options))
		for j, branch := range draft.Options {
			if strings.TrimSpace(branch) == "" || undetermined.MatchString(branch) {
				return nil, false
			}
			options[fmt.Sprintf("o%d", j+1)] = branch
		}
		qs = append(qs, question{
			Key:          fmt.Sprintf("q%d", i+1),
			Instructions: draft.Instructions,
			Options:      options,
		})
	}
	return qs, true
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

type stageFailure struct{ cause error }

func (e stageFailure) Error() string { return e.cause.Error() }
func (e stageFailure) Unwrap() error { return e.cause }

type adjudicationResult struct {
	Key          string            `json:"key"`
	Instructions string            `json:"instructions"`
	Options      map[string]string `json:"options"`
	Decision     any               `json:"decision"`
	Branch       any               `json:"branch"`
	Confidence   any               `json:"confidence"`
	ResolvedBy   string            `json:"resolved_by"`
	Raw          any               `json:"raw"`
}

type adjudicationState struct {
	Stage         string               `json:"stage"`
	Strategy      string               `json:"strategy"`
	Questions     []question           `json:"questions"`
	Results       []adjudicationResult `json:"results"`
	Answers       object               `json:"answers"`
	Unresolved    []string             `json:"unresolved"`
	Source        string               `json:"source"`
	Model         any                  `json:"model"`
	FallbackModel any                  `json:"fallback_model"`
	Rendered      string               `json:"rendered"`
}

func newAdjudicationState(c object, qs []question) *adjudicationState {
	state := &adjudicationState{
		Stage:     "jev",
		Strategy:  strategyOf(c),
		Questions: qs,
		Answers:   object{},
		Source:    "pending",
	}
	state.initResults()
	return state
}

func (a *adjudicationState) initResults() {
	if len(a.Results) == len(a.Questions) {
		return
	}
	a.Results = make([]adjudicationResult, len(a.Questions))
	for i, q := range a.Questions {
		a.Results[i] = adjudicationResult{
			Key:          q.Key,
			Instructions: q.Instructions,
			Options:      q.Options,
			ResolvedBy:   "unresolved",
		}
	}
}

func (a *adjudicationState) index(key string) int {
	for i := range a.Results {
		if a.Results[i].Key == key {
			return i
		}
	}
	return -1
}

func (a *adjudicationState) unresolved() []question {
	var out []question
	for _, q := range a.Questions {
		i := a.index(q.Key)
		if i < 0 || a.Results[i].Decision == nil {
			out = append(out, q)
		}
	}
	return out
}

func (a *adjudicationState) sync() {
	unresolved := []string{}
	for i := range a.Results {
		if a.Results[i].Decision == nil {
			unresolved = append(unresolved, a.Results[i].Key)
		}
	}
	a.Unresolved = unresolved
}

func (a *adjudicationState) object() object {
	a.sync()
	raw, _ := json.Marshal(a)
	var out object
	_ = json.Unmarshal(raw, &out)
	return out
}

func (a *adjudicationState) complete() {
	a.Stage = "complete"
	a.sync()
	lines := []string{"【预推演分支终审｜推演必须照做】"}
	missing := []string{}
	for _, v := range a.Results {
		if v.Decision == nil {
			missing = append(missing, "- "+v.Instructions+" → 推演不得将其作为胜负依据")
			continue
		}
		conf := "n/a"
		if n, ok := v.Confidence.(float64); ok {
			conf = fmt.Sprintf("%.2f", n)
		}
		lines = append(lines, fmt.Sprintf("%d. %s → %s：%s（置信 %s，%s）", len(lines), v.Instructions, v.Decision, v.Branch, conf, v.ResolvedBy))
	}
	if len(missing) > 0 {
		lines = append(append(lines, "【未决】"), missing...)
	}
	a.Rendered = strings.Join(lines, "\n")
}

func decodeAdjudication(value any) *adjudicationState {
	if value == nil {
		return nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var state adjudicationState
	if json.Unmarshal(raw, &state) != nil || len(state.Questions) == 0 {
		return nil
	}
	if state.Answers == nil {
		state.Answers = object{}
	}
	state.initResults()
	if state.Stage == "" {
		if len(state.unresolved()) == 0 {
			state.complete()
		} else {
			state.Stage = "fallback"
		}
	}
	if state.Rendered == "" && state.Stage == "complete" {
		state.complete()
	}
	return &state
}

func (a *adjudicationState) applyAnswers(qs []question, resp object, resolvedBy string) int {
	answers := obj(resp, "answers")
	resolved := 0
	for _, q := range qs {
		idx := a.index(q.Key)
		if idx < 0 || a.Results[idx].Decision != nil {
			continue
		}
		answer := obj(answers, q.Key)
		if len(answer) == 0 {
			continue
		}
		a.Results[idx].Raw = answer
		a.Answers[q.Key] = answer
		if key, prob := choose(q, answer); key != "" {
			a.Results[idx].Decision = key
			a.Results[idx].Branch = q.Options[key]
			a.Results[idx].Confidence = prob
			a.Results[idx].ResolvedBy = resolvedBy
			resolved++
		}
	}
	if resolved > 0 {
		switch resolvedBy {
		case "jev":
			if a.Source == "" || a.Source == "pending" || a.Source == "fallback_llm" {
				a.Source = "jev"
			}
		case "liquid":
			a.Source = "jev+liquid"
		case "fallback_llm":
			if a.Source == "" || a.Source == "pending" {
				a.Source = "fallback_llm"
			} else if !strings.Contains(a.Source, "fallback") {
				a.Source += "+fallback"
			}
		}
	}
	return resolved
}

func optionsText(options map[string]string) string {
	keys := make([]string, 0, len(options))
	for key := range options {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	lines := make([]string, 0, len(keys))
	for _, key := range keys {
		lines = append(lines, key+"："+options[key])
	}
	return strings.Join(lines, "\n")
}

func (s *server) saveAdjudication(ctx context.Context, j job, state *adjudicationState, accepted []acceptedAttempt) error {
	return s.checkpoint(ctx, j, accepted, "", func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET adjudication_json=$2 WHERE id=$1", j.Target, state.object())
		return err
	})
}

func (s *server) decisionCall(ctx context.Context, j job, c object, state *adjudicationState, role, label, step string) ([]acceptedAttempt, error) {
	qs := state.unresolved()
	if len(qs) == 0 {
		return nil, nil
	}
	batch := object{}
	for _, q := range qs {
		batch[q.Key] = object{"type": "choice", "instructions": q.Instructions, "criteria": q.Options}
	}
	attempt := acceptedAttempt{Node: "scenario_" + label + "_decision", Step: step}
	raw, err := s.request(ctx, j, attempt, object{"state": battleContext(c), "questions": batch}, role, nil)
	if err != nil {
		if failureReason(err) != "" {
			return nil, stageFailure{err}
		}
		if errors.Is(err, errExecutionPending) || errors.Is(err, context.Canceled) || ctx.Err() != nil {
			return nil, err
		}
		// Ordinary decision failure leaves these questions unresolved for the next level.
		return nil, nil
	}
	var resp object
	if json.Unmarshal(raw, &resp) != nil || str(resp, "model") == "" || resp["answers"] == nil {
		return nil, nil
	}
	if model := str(resp, "model"); label == "liquid" {
		state.FallbackModel = model
	} else {
		state.Model = model
	}
	if state.applyAnswers(qs, resp, label) == 0 {
		return nil, nil
	}
	return []acceptedAttempt{attempt}, nil
}

func (s *server) fallbackDecisions(ctx context.Context, j job, state *adjudicationState) error {
	qs := state.unresolved()
	if len(qs) == 0 {
		return nil
	}
	workerCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	tasks := make(chan question, len(qs))
	results := make(chan struct {
		q      question
		a      acceptedAttempt
		choice string
		err    error
	}, len(qs))
	for _, q := range qs {
		tasks <- q
	}
	close(tasks)
	workers := min(3, len(qs))
	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			for q := range tasks {
				if workerCtx.Err() != nil {
					return
				}
				var answer struct {
					Choice string `json:"choice"`
				}
				a, err := s.model(workerCtx, j, "scenario_decision_fallback", "fallback:"+q.Key,
					map[string]string{"question": q.Instructions, "options": optionsText(q.Options)}, nil, &answer,
					func() error {
						if _, ok := q.Options[answer.Choice]; !ok {
							return errors.New("invalid fallback choice")
						}
						return nil
					})
				results <- struct {
					q      question
					a      acceptedAttempt
					choice string
					err    error
				}{q, a, answer.Choice, err}
			}
		})
	}
	go func() {
		wg.Wait()
		close(results)
	}()
	var nodeErr, fatalErr error
	for result := range results {
		if result.err != nil {
			if failureReason(result.err) != "" || errors.Is(result.err, errExecutionPending) || errors.Is(result.err, context.Canceled) || ctx.Err() != nil {
				if fatalErr == nil {
					fatalErr = result.err
					cancel()
				}
			} else if nodeErr == nil {
				nodeErr = result.err
			}
			continue
		}
		idx := state.index(result.q.Key)
		if idx >= 0 {
			state.Results[idx].Decision = result.choice
			state.Results[idx].Branch = result.q.Options[result.choice]
			state.Results[idx].Confidence = nil
			state.Results[idx].ResolvedBy = "fallback_llm"
			state.Results[idx].Raw = object{"type": "choice", "choice": result.choice}
			state.Answers[result.q.Key] = state.Results[idx].Raw
			if state.Source == "" || state.Source == "pending" {
				state.Source = "fallback_llm"
			} else if !strings.Contains(state.Source, "fallback") {
				state.Source += "+fallback"
			}
		}
		if err := s.saveAdjudication(ctx, j, state, []acceptedAttempt{result.a}); err != nil {
			cancel()
			return err
		}
	}
	if fatalErr != nil {
		if errors.Is(fatalErr, errExecutionPending) || errors.Is(fatalErr, context.Canceled) || ctx.Err() != nil {
			return fatalErr
		}
		return stageFailure{fatalErr}
	}
	if nodeErr != nil {
		return stageFailure{nodeErr}
	}
	state.complete()
	return s.saveAdjudication(ctx, j, state, nil)
}

func (s *server) adjudicate(ctx context.Context, j job, c object, existing *adjudicationState) (*adjudicationState, error) {
	state := existing
	if state == nil {
		var raw struct {
			Questions []questionDraft `json:"questions"`
		}
		var qs []question
		a, err := s.model(ctx, j, "scenario_pre_deduction", "questions", map[string]string{"battle_context": battleContext(c)}, nil, &raw, func() error {
			var ok bool
			qs, ok = buildQuestions(raw.Questions)
			if !ok {
				return errors.New("invalid pre-deduction")
			}
			return nil
		})
		if err != nil {
			if errors.Is(err, errExecutionPending) || errors.Is(err, context.Canceled) || ctx.Err() != nil {
				return nil, err
			}
			return nil, stageFailure{err}
		}
		state = newAdjudicationState(c, qs)
		if err = s.saveAdjudication(ctx, j, state, []acceptedAttempt{a}); err != nil {
			return nil, err
		}
	}
	if state.Strategy == "" {
		state.Strategy = strategyOf(c)
	}
	for state.Stage != "complete" {
		switch state.Stage {
		case "jev", "jev_retry", "liquid":
			if len(state.unresolved()) == 0 {
				state.complete()
				if err := s.saveAdjudication(ctx, j, state, nil); err != nil {
					return nil, err
				}
				continue
			}
			role, label, step, next := "primary", "jev", "primary", "jev_retry"
			if state.Stage == "jev_retry" {
				step, next = "primary_retry", "liquid"
			} else if state.Stage == "liquid" {
				role, label, step, next = "challenger", "liquid", "challenger", "fallback"
			}
			accepted, err := s.decisionCall(ctx, j, c, state, role, label, step)
			if err != nil {
				return nil, err
			}
			state.Stage = next
			if len(state.unresolved()) == 0 {
				state.complete()
			}
			if err = s.saveAdjudication(ctx, j, state, accepted); err != nil {
				return nil, err
			}
		case "fallback":
			if err := s.fallbackDecisions(ctx, j, state); err != nil {
				return nil, err
			}
		default:
			return nil, fmt.Errorf("invalid adjudication stage: %s", state.Stage)
		}
	}
	return state, nil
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
	return s.failBattleWith(ctx, j, cause, nil)
}

func (s *server) failBattleWith(ctx context.Context, j job, cause error, status object) error {
	j.FailureReason = failureReason(cause)
	err := s.checkpoint(ctx, j, nil, "failed", func(tx pgx.Tx) error {
		if status == nil {
			_, e := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET status='failed',finished_at=now(),
				derived=CASE WHEN $2='' THEN derived ELSE
					(coalesce(derived::jsonb,'{}')||jsonb_build_object('failure_reason',$2::text))::json END
				WHERE id=$1 AND status='resolving'`, j.Target, j.FailureReason)
			return e
		}
		_, e := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET status='failed',finished_at=now(),
			derived=(coalesce(derived::jsonb,'{}')||jsonb_build_object('narration_status',$3::jsonb)||
				CASE WHEN $2='' THEN '{}'::jsonb ELSE jsonb_build_object('failure_reason',$2::text) END)::json
			WHERE id=$1 AND status='resolving'`, j.Target, j.FailureReason, quoted(status))
		return e
	})
	if err == nil {
		s.terminal(ctx, j.Target, "failed")
	}
	return err
}

func (s *server) narrate(ctx context.Context, j job, c, adj object, b skeleton, lane string) (string, acceptedAttempt, error) {
	node, step := "scenario_narration_"+lane, lane
	var text string
	var push func(string)
	if lane != "global" || c["unlocked"] == true {
		push = s.sender(ctx, j, lane)
	}
	var delta func(string)
	if lane == "global" {
		delta = push
	}
	a, e := s.model(ctx, j, node, step, narrationArgs(c, adj, b, lane), delta, &text, func() error {
		if strings.TrimSpace(text) == "" {
			return errors.New("empty narration")
		}
		return nil
	})
	text = strings.TrimSpace(text)
	if push != nil {
		if e != nil {
			s.sender(ctx, j, lane)
		} else if lane != "global" {
			push(text)
		}
	}
	return text, a, e
}

func viewsIndex(messages []object) int {
	for i, m := range messages {
		if m["role"] == "views" {
			return i
		}
	}
	return -1
}

func (s *server) retryNarration(ctx context.Context, j job, c object) error {
	if c["deduction_json"] == nil {
		return errors.New("missing deduction")
	}
	var b skeleton
	if err := json.Unmarshal([]byte(quoted(c["deduction_json"])), &b); err != nil {
		return err
	}
	states := obj(obj(c, "derived"), "narration_status")
	selected := map[string]bool{}
	for _, v := range values(j.Payload["lanes"]) {
		if lane, ok := v.(string); ok {
			selected[lane] = true
		}
	}
	run := []string{}
	for _, lane := range lanes {
		if (states[lane] == "unavailable" || states[lane] == "retrying") && (len(selected) == 0 || selected[lane]) {
			run = append(run, lane)
		}
	}
	if len(run) == 0 {
		return nil
	}
	messages := list(c, "messages")
	turnIdx := viewsIndex(messages)
	if turnIdx < 0 {
		return errors.New("missing views turn")
	}
	turn := messages[turnIdx]
	adj := obj(c, "adjudication_json")
	type result struct {
		side, text string
		a          acceptedAttempt
		err        error
	}
	ch := make(chan result, len(run))
	var wg sync.WaitGroup
	for _, lane := range run {
		wg.Go(func() {
			text, a, err := s.narrate(ctx, j, c, adj, b, lane)
			ch <- result{lane, text, a, err}
		})
	}
	wg.Wait()
	close(ch)
	accepted := []acceptedAttempt{}
	derived := obj(c, "derived")
	for v := range ch {
		if errors.Is(v.err, errExecutionPending) || errors.Is(v.err, context.Canceled) || ctx.Err() != nil {
			return v.err
		}
		if v.err != nil {
			if errors.Is(v.err, errNoPoints) {
				derived["failure_reason"] = errNoPoints.Error()
			}
			states[v.side] = "unavailable"
			turn[laneField[v.side]] = ""
			continue
		}
		states[v.side] = "ready"
		turn[laneField[v.side]] = v.text
		accepted = append(accepted, v.a)
	}
	derived["narration_status"] = states
	return s.checkpoint(ctx, j, accepted, "done", func(tx pgx.Tx) error {
		_, e := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET messages=$2,derived=$3 WHERE id=$1", j.Target, messages, derived)
		return e
	})
}

func (s *server) battle(ctx context.Context, j job) error {
	// Business content retries and the per-question decision fallback share this
	// action's forecast; keep the reservation conservative.
	j.ForecastCalls = max(j.ForecastCalls, 32)
	c, err := loadBattle(ctx, s.store.db, j.Target)
	if err != nil {
		return err
	}
	if c["status"] == "won" || c["status"] == "lost" {
		return s.retryNarration(ctx, j, c)
	}
	var state *adjudicationState
	if adj := obj(c, "adjudication_json"); len(adj) > 0 {
		state = decodeAdjudication(adj)
	}
	if state == nil || state.Stage != "complete" {
		state, err = s.adjudicate(ctx, j, c, state)
		if err != nil {
			var failure stageFailure
			if errors.As(err, &failure) {
				return s.failBattle(ctx, j, failure.cause)
			}
			return err
		}
	}
	adj := state.object()
	var b skeleton
	if c["deduction_json"] == nil {
		var sk skeleton
		a, e := s.model(ctx, j, "scenario_battle_skeleton", "skeleton", map[string]string{
			"battle_context": battleContext(c),
			"adjudication":   str(adj, "rendered"),
		}, nil, &sk, func() error {
			if !sk.valid() {
				return errors.New("invalid skeleton")
			}
			return nil
		})
		if errors.Is(e, errExecutionPending) || errors.Is(e, context.Canceled) || ctx.Err() != nil {
			return e
		}
		if e != nil {
			return s.failBattle(ctx, j, e)
		}
		b = sk
		if err = s.checkpoint(ctx, j, []acceptedAttempt{a}, "", func(tx pgx.Tx) error {
			_, e := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET deduction_json=$2 WHERE id=$1", j.Target, b)
			return e
		}); err != nil {
			return err
		}
	} else if err = json.Unmarshal([]byte(quoted(c["deduction_json"])), &b); err != nil {
		return err
	}
	type result struct {
		side, text string
		a          acceptedAttempt
		err        error
	}
	ch := make(chan result, len(lanes))
	var wg sync.WaitGroup
	for _, lane := range lanes {
		wg.Go(func() { text, a, e := s.narrate(ctx, j, c, adj, b, lane); ch <- result{lane, text, a, e} })
	}
	wg.Wait()
	close(ch)
	turn := object{"role": "views", "created_at": timestamp(), "achieved": b.Outcome == "achieved"}
	status := object{}
	accepted := []acceptedAttempt{}
	successes := 0
	var firstErr error
	for v := range ch {
		if errors.Is(v.err, errExecutionPending) || errors.Is(v.err, context.Canceled) || ctx.Err() != nil {
			return v.err
		}
		if v.err != nil {
			if firstErr == nil {
				firstErr = v.err
			}
			status[v.side] = "unavailable"
			turn[laneField[v.side]] = ""
			continue
		}
		successes++
		accepted = append(accepted, v.a)
		status[v.side] = "ready"
		turn[laneField[v.side]] = v.text
	}
	if successes == 0 {
		if firstErr == nil {
			firstErr = errors.New("narration failed")
		}
		return s.failBattleWith(ctx, j, firstErr, status)
	}
	won := b.Outcome == "achieved"
	outcome := "lost"
	if won {
		outcome = "won"
	}
	err = s.checkpoint(ctx, j, accepted, "done", func(tx pgx.Tx) error {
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
	return nil
}
