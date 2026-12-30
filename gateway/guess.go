package main

import (
	"context"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var separators = regexp.MustCompile(`[\n，,；;、]`)

func splitAtoms(text string) []object {
	items := []object{}
	for _, part := range separators.Split(text, -1) {
		if v := strings.Trim(strings.TrimSpace(part), "。．."); v != "" {
			items = append(items, object{"index": len(items) + 1, "text": v, "status": "ready"})
		}
	}
	return items
}

// Limit new submissions before allocating a pair for every atom and ability.
func newGuessAtoms(text string) ([]object, error) {
	if utf8.RuneCountInString(text) > 1000 {
		return nil, invalid("每次猜测最多 1000 字")
	}
	atoms := splitAtoms(text)
	if len(atoms) == 0 {
		return nil, apiError{400, "猜词不能为空"}
	}
	if len(atoms) > 32 {
		return nil, invalid("每次最多道出 32 条猜测，请分次提交")
	}
	return atoms, nil
}

func beginGuess(ctx context.Context, tx pgx.Tx, user int64, c, p, data object, verify bool) (object, error) {
	if obj(c, "scenario_snapshot")["level_number"] != nil {
		return nil, conflict("请在篇目中询问")
	}
	if c["status"] == "failed" || c["guess_in_flight"] == true || c["verify_in_flight"] == true {
		return nil, conflict("当前无法提交，请检查对局状态")
	}
	id, roster := str(c, "id"), str(c, "roster_id")
	var busy bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM llm_gateway.jobs
		WHERE user_id=$1 AND payload->>'roster_id'=$2 AND kind IN ('guess','verify') AND state IN ('ready','running'))`,
		user, roster).Scan(&busy); err != nil {
		return nil, err
	}
	if busy {
		return nil, conflict("这方刻印已有猜测或检定正在进行")
	}
	ref := uuid.NewString()
	payload := object{"roster_id": roster, "round": ref}
	credits := num(p, "guess_credits")
	out := object{"status": "accepted", "guess_credits": credits}
	kind := "guess"
	if verify {
		if len(list(p, "guess_rounds")) == 0 {
			return nil, apiError{400, "请先道出猜测"}
		}
		kind = "verify"
		payload["created_at"] = timestamp()
		out["verification_id"] = ref
		out["verify_in_flight"] = true
		if _, err := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET verify_in_flight=true WHERE id=$1", id); err != nil {
			return nil, err
		}
	} else {
		text := strings.TrimSpace(str(data, "text"))
		atoms, err := newGuessAtoms(text)
		if err != nil {
			return nil, err
		}
		if credits < 1 {
			return nil, apiError{400, "当前没有可用的提问次数"}
		}
		n := num(c, "guess_attempts") + 1
		rec := object{"id": ref, "text": text, "challenge_id": id, "attempt": n, "status": "matching", "atoms": atoms, "matches": []object{}, "comments": []object{}, "created_at": timestamp()}
		if _, err := tx.Exec(ctx, `UPDATE scenario_roster_progress SET guess_credits=guess_credits-1,guess_history=$3,guess_rounds=$4,updated_at=now() WHERE roster_id=$1 AND challenger_id=$2`, roster, user, append(values(p["guess_history"]), text), append(list(p, "guess_rounds"), rec)); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE scenario_challenge_runs SET guess_in_flight=true,guess_attempts=$2,guesses=$3 WHERE id=$1`, id, n, append(list(c, "guesses"), rec)); err != nil {
			return nil, err
		}
		out["round_id"] = ref
		out["guess_credits"] = credits - 1
		out["guess_attempts"] = n
	}
	return out, enqueue(ctx, tx, job{ID: kind + ":" + id + ":" + ref, Kind: kind, Target: id, User: user, Payload: payload})
}

func chatLog(rounds []object, index int) string {
	lines := []string{}
	for i, r := range rounds {
		lines = append(lines, fmt.Sprintf("第 %d 轮", i+1), "猜测："+str(r, "text"))
		var items []string
		for _, group := range list(r, "comments") {
			if num(group, "index") != index {
				continue
			}
			for _, a := range list(group, "items") {
				v := str(a, "verdict")
				items = append(items, "「"+str(a, "text")+"」"+v)
			}
		}
		if len(items) > 0 {
			lines = append(lines, "点评："+strings.Join(items, "；"))
		}
	}
	return strings.Join(lines, "\n")
}
func addMatch(rec, card, match object) {
	rec["matches"] = append(list(rec, "matches"), match)
	if match["status"] == "failed" {
		return
	}
	text, v := str(match, "text"), str(match, "verdict")
	for _, prev := range list(card, "feedback") {
		if prev["text"] == text && prev["round"] == rec["id"] {
			return
		}
	}
	card["feedback"] = append(list(card, "feedback"), object{"text": text, "verdict": v, "round": rec["id"]})
	index := num(match, "card_index")
	var group object
	for _, g := range list(rec, "comments") {
		if num(g, "index") == index {
			group = g
			break
		}
	}
	if group == nil {
		group = object{"index": index}
		rec["comments"] = append(list(rec, "comments"), group)
	}
	group["items"] = append(list(group, "items"), object{"text": text, "verdict": v})
	if v == "是" || v == "部分是" {
		for _, prev := range values(card["matched"]) {
			if prev == text {
				return
			}
		}
		card["matched"] = append(values(card["matched"]), text)
	}
}

type guessResult struct {
	index    int
	match    object
	accepted acceptedAttempt
	err      error
}

func (s *server) applyGuess(parent context.Context, j job, prefix string, arts, cards, rounds []object, rec object, save func([]acceptedAttempt) error) ([]acceptedAttempt, error) {
	// Read immutable inputs while a single consumer owns progress and checkpoints.
	work, ctx := errgroup.WithContext(parent)
	results := make(chan guessResult, 4)
	verify := rec == nil
	atoms := list(rec, "atoms")
	if verify {
		atoms = []object{{}}
	}
	if len(atoms) == 0 {
		return nil, errors.New("empty guess")
	}
	type pair struct{ ai, ci int }
	tasks := make(chan pair)
	completed := map[[2]int]bool{}
	for _, m := range list(rec, "matches") {
		completed[[2]int{num(m, "atom_index"), num(m, "card_index")}] = true
	}
	existing := make([]string, len(cards))
	for i, c := range cards {
		var clues []string
		for _, v := range values(c["matched"]) {
			clues = append(clues, "- "+fmt.Sprint(v))
		}
		existing[i] = strings.Join(clues, "\n")
		if existing[i] == "" {
			existing[i] = "（暂无）"
		}
	}
	pending := []int{}
	for i, c := range cards {
		if c["cracked"] != true && (!verify || str(c, "verified_job") != j.ID || j.Kind == "inquiry") {
			pending = append(pending, i)
		}
	}
	j.ForecastCalls = max(j.ForecastCalls, len(atoms)*len(pending)*max(contentAttempts("guess_pair"), contentAttempts("guess_verify")))
	work.Go(func() error {
		defer close(tasks)
		for ai := range atoms {
			for _, ci := range pending {
				if completed[[2]int{ai + 1, ci + 1}] {
					continue
				}
				select {
				case tasks <- pair{ai, ci}:
				case <-ctx.Done():
					return ctx.Err()
				}
			}
		}
		return nil
	})
	for range 4 {
		work.Go(func() error {
			for task := range tasks {
				ai, ci := task.ai, task.ci
				art := str(arts[ci], "name") + "：" + str(arts[ci], "effect")
				var result guessResult
				result.index = ci
				if verify {
					var v struct {
						Cracked *bool
						Missing string
					}
					result.accepted, result.err = s.model(ctx, j, "guess_verify", fmt.Sprintf("%sverify:%d", prefix, ci), map[string]string{"history": chatLog(rounds, ci+1), "ability": art}, nil, &v, func() error {
						if v.Cracked == nil {
							return errors.New("missing verification")
						}
						return nil
					})
					cracked := result.err == nil && *v.Cracked
					if result.err != nil {
						v.Missing = "检定失联，请稍后重试。"
					} else if cracked {
						v.Missing = ""
					}
					result.match = object{"id": j.Payload["round"], "created_at": j.Payload["created_at"],
						"round": len(rounds), "cracked": cracked, "missing": v.Missing, "valid": result.err == nil}
				} else {
					text := str(atoms[ai], "text")
					var m struct{ Text, Verdict, Reason string }
					m.Verdict = "不能确定"
					result.accepted, result.err = s.model(ctx, j, "guess_pair", fmt.Sprintf("%spair:%d:%d", prefix, ai+1, ci+1), map[string]string{"item_text": text, "ability": art, "existing": existing[ci]}, nil, &m, func() error {
						switch m.Verdict {
						case "是", "否", "部分是", "不能确定":
							return nil
						}
						return errors.New("invalid verdict")
					})
					status := "complete"
					if result.err != nil {
						status = "failed"
						m.Verdict = "不能确定"
					}
					result.match = object{"atom_index": ai + 1, "card_index": ci + 1, "status": status, "text": text, "verdict": verdict(m.Verdict)}
				}
				if reason := failureReason(result.err); reason != "" {
					result.match["failure_reason"] = reason
				}
				select {
				case results <- result:
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			return nil
		})
	}
	done := make(chan error, 1)
	go func() { done <- work.Wait(); close(results) }()
	accepted := []acceptedAttempt{}
	var failure error
	for result := range results {
		if failure != nil {
			continue
		}
		if result.err != nil && (j.Kind == "inquiry" || errors.Is(result.err, errExecutionPending) || parent.Err() != nil) {
			failure = result.err
			continue
		}
		card := cards[result.index]
		if verify {
			card["verifies"] = append(list(card, "verifies"), result.match)
			card["missing"] = result.match["missing"]
			if j.Kind != "inquiry" {
				card["verified_job"] = j.ID
				card["verified_ok"] = result.err == nil
				card["verify_failure_reason"] = str(result.match, "failure_reason")
			}
			if result.match["cracked"] == true {
				card["cracked"] = true
				card["cracked_round"] = len(rounds)
			}
		} else {
			addMatch(rec, card, result.match)
		}
		if result.err == nil {
			accepted = append(accepted, result.accepted)
		}
		if save != nil {
			failure = save(accepted)
			accepted = nil
		}
	}
	if err := <-done; err != nil {
		return nil, err
	}
	return accepted, failure
}

func (s *server) guess(ctx context.Context, j job) error {
	if j.Kind == "inquiry" {
		return s.inquiry(ctx, j)
	}
	c, err := loadBattle(ctx, s.store.db, j.Target)
	if err != nil {
		return err
	}
	arts := list(obj(c, "roster_snapshot"), "abilities")
	p := obj(c, "progress")
	cards := aligned(list(p, "cracked_cards"), arts, false)
	rounds, local := list(p, "guess_rounds"), list(c, "guesses")
	var rec object
	if j.Kind == "guess" {
		for _, r := range rounds {
			if r["id"] == j.Payload["round"] {
				rec = r
			}
		}
		if rec == nil {
			return s.checkpoint(ctx, j, nil, "failed", func(tx pgx.Tx) error {
				_, e := tx.Exec(ctx, "UPDATE scenario_challenge_runs SET guess_in_flight=false WHERE id=$1", j.Target)
				return e
			})
		}
		for i, r := range local {
			if r["id"] == rec["id"] {
				local[i] = rec
			}
		}
	}
	refund := false
	save := func(final string, a []acceptedAttempt) error {
		return s.checkpoint(ctx, j, a, final, func(tx pgx.Tx) error {
			credit := 0
			if refund {
				credit = 1
			}
			_, e := tx.Exec(ctx, `UPDATE scenario_roster_progress SET cracked_cards=$3,guess_rounds=$4,
				guess_credits=guess_credits+$5,updated_at=now()
 WHERE roster_id=$1 AND challenger_id=$2`, c["roster_id"], j.User, cards, rounds, credit)
			if e != nil {
				return e
			}
			_, e = tx.Exec(ctx, `UPDATE scenario_challenge_runs SET guesses=$2,guess_in_flight=$3,verify_in_flight=$4 WHERE id=$1`, j.Target, local, final == "" && j.Kind == "guess", final == "" && j.Kind == "verify")
			return e
		})
	}
	_, err = s.applyGuess(ctx, j, "", arts, cards, rounds, rec, func(a []acceptedAttempt) error { return save("", a) })
	if err != nil {
		return err
	}
	final := "done"
	if rec != nil {
		rec["status"] = "complete"
		valid := false
		for _, match := range list(rec, "matches") {
			valid = valid || match["status"] == "complete"
			if reason := str(match, "failure_reason"); reason != "" {
				j.FailureReason = reason
			}
		}
		if !valid {
			rec["status"], refund, final = "failed", true, "failed"
			if j.FailureReason != "" {
				rec["failure_reason"] = j.FailureReason
			}
		}
	} else {
		attempted, valid := false, false
		for _, card := range cards {
			if card["verified_job"] != j.ID {
				continue
			}
			attempted = true
			valid = valid || card["verified_ok"] == true
			if reason := str(card, "verify_failure_reason"); reason != "" {
				j.FailureReason = reason
			}
		}
		if attempted && !valid {
			final = "failed"
		}
	}
	return save(final, nil)
}

func (s *server) inquiry(ctx context.Context, j job) error {
	level, err := one(ctx, s.store.db, "SELECT to_jsonb(s) FROM scenarios s WHERE id=$1", j.Target)
	if err != nil {
		return err
	}
	p, err := one(ctx, s.store.db, "SELECT to_jsonb(p) FROM scenario_roster_progress p WHERE roster_id=$1 AND challenger_id=$2", j.Target, j.User)
	if err != nil {
		return err
	}
	marker := obj(p, "inquiry_job")
	abort := func(cause error) error {
		j.FailureReason = failureReason(cause)
		return s.checkpoint(ctx, j, nil, "failed", func(tx pgx.Tx) error {
			_, e := tx.Exec(ctx, `UPDATE scenario_roster_progress SET inquiry_job=$3 WHERE roster_id=$1 AND challenger_id=$2 AND inquiry_job->>'token'=$4`, j.Target, j.User, object{
				"error":          failureMessage(j.FailureReason, "询问未完成，原结果和次数已保留，请重试。"),
				"failure_reason": j.FailureReason,
			}, j.ID)
			return e
		})
	}
	if marker["token"] != j.ID || marker["revision"] != level["ability_revision"] || num(marker, "expires") <= int(time.Now().Unix()) {
		return abort(nil)
	}
	arts, err := rosterArts(ctx, s.store.db, j.Target, "")
	if err != nil {
		return err
	}
	op := obj(marker, "operation")
	refresh := op["kind"] == "refresh"
	cards, rounds := aligned(list(p, "cracked_cards"), arts, false), list(p, "guess_rounds")
	steps := []object{op}
	ops := list(p, "operations")
	if refresh {
		steps = ops
		cards = aligned(nil, arts, false)
		rounds = []object{}
	}
	for _, step := range steps {
		calls := 1
		if step["kind"] == "guess" {
			calls = len(splitAtoms(str(step, "text")))
		}
		j.ForecastCalls += calls * len(cards)
	}
	var accepted []acceptedAttempt
	for i, step := range steps {
		var rec object
		if step["kind"] == "guess" {
			rec = object{"id": step["id"], "created_at": step["created_at"], "text": step["text"], "status": "complete", "atoms": splitAtoms(str(step, "text")), "comments": []object{}}
		} else {
			j.Payload["round"], j.Payload["created_at"] = step["id"], step["created_at"]
		}
		a, e := s.applyGuess(ctx, j, fmt.Sprintf("step-%d:", i+1), arts, cards, rounds, rec, nil)
		if e != nil {
			if errors.Is(e, errExecutionPending) || ctx.Err() != nil {
				return e
			}
			return abort(e)
		}
		accepted = append(accepted, a...)
		if rec != nil {
			rounds = append(rounds, rec)
		}
		if i+1 < len(steps) {
			marker["done"] = i + 1
			marker["expires"] = time.Now().Unix() + 1800
			err = s.checkpoint(ctx, j, nil, "", func(tx pgx.Tx) error {
				tag, e := tx.Exec(ctx, `UPDATE scenario_roster_progress SET inquiry_job=$3 WHERE roster_id=$1 AND challenger_id=$2 AND inquiry_job->>'token'=$4`, j.Target, j.User, marker, j.ID)
				if e == nil && tag.RowsAffected() == 0 {
					return pgx.ErrNoRows
				}
				return e
			})
			if err != nil {
				return err
			}
		}
	}
	err = s.checkpoint(ctx, j, accepted, "done", func(tx pgx.Tx) error {
		var rev int
		if e := tx.QueryRow(ctx, "SELECT ability_revision FROM scenarios WHERE id=$1 FOR UPDATE", j.Target).Scan(&rev); e != nil {
			return e
		}
		if rev != num(level, "ability_revision") {
			return pgx.ErrNoRows
		}
		syncRevision := num(p, "synced_revision")
		if refresh || len(ops) == 0 {
			syncRevision = rev
		}
		history := values(p["guess_history"])
		cost := 0
		if !refresh {
			ops = append(ops, op)
			if op["kind"] == "guess" {
				cost = 1
				history = append(history, op["text"])
			}
		}
		tag, e := tx.Exec(ctx, `UPDATE scenario_roster_progress SET inquiry_job=NULL,guess_history=$3,cracked_cards=$4,guess_rounds=$5,operations=$6,synced_revision=$7,guess_credits=guess_credits-$8,updated_at=now()
 WHERE roster_id=$1 AND challenger_id=$2 AND inquiry_job->>'token'=$9 AND guess_credits>=$8 AND (inquiry_job->>'expires')::float8>extract(epoch FROM now())`, j.Target, j.User, history, cards, rounds, ops, syncRevision, cost, j.ID)
		if e != nil {
			return e
		}
		if tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		if allCracked(cards, len(arts)) {
			_, e = tx.Exec(ctx, `UPDATE scenario_challenge_runs SET text_unlocked=true WHERE roster_id=$1 AND challenger_id=$2 AND (scenario_snapshot->>'ability_revision')::int=$3`, j.Target, j.User, rev)
		}
		return e
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return abort(nil)
	}
	return err
}
