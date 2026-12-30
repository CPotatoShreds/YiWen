package main

import (
	"context"
	"net/http"
	"strings"
)

func values(v any) []any {
	switch xs := v.(type) {
	case []any:
		return xs
	case []string:
		out := make([]any, len(xs))
		for i, x := range xs {
			out[i] = x
		}
		return out
	case []object:
		out := make([]any, len(xs))
		for i, x := range xs {
			out[i] = x
		}
		return out
	}
	return []any{}
}
func allCracked(cards []object, n int) bool {
	if n == 0 || len(cards) < n {
		return false
	}
	for _, card := range cards[:n] {
		if card["cracked"] != true {
			return false
		}
	}
	return true
}
func loadBattle(ctx context.Context, q queryer, id string) (object, error) {
	c, err := one(ctx, q, `SELECT to_jsonb(c)||jsonb_build_object('progress',to_jsonb(p),'owner_id',r.owner_id,'username',u.username)
 FROM scenario_challenge_runs c JOIN scenario_rosters r ON c.roster_id=r.id JOIN users u ON u.id=c.challenger_id
 LEFT JOIN scenario_roster_progress p ON p.roster_id=c.roster_id AND p.challenger_id=c.challenger_id WHERE c.id=$1`, id)
	if err != nil {
		return nil, err
	}
	self := c["owner_id"] == c["challenger_id"]
	unlocked := self || allCracked(list(obj(c, "progress"), "cracked_cards"), len(list(obj(c, "roster_snapshot"), "abilities")))
	if c["owner_id"] == nil {
		unlocked = c["text_unlocked"] == true
	}
	c["self"] = self
	c["unlocked"] = unlocked
	return c, nil
}
func viewSide(c object, user int64) string {
	if int64(num(c, "challenger_id")) == user {
		if c["self"] == true {
			return "both"
		}
		return "challenger"
	}
	if int64(num(c, "owner_id")) == user {
		return "guardian"
	}
	return ""
}
func publicDerived(won any) object {
	reason := ""
	if won == true {
		reason = "挑战者达成卷面胜利条件。"
	} else if won == false {
		reason = "挑战者未达成卷面胜利条件。"
	}
	return object{"achieved": won, "reason": reason}
}
func visibleTurn(m object, side string, unlocked bool) object {
	switch m["role"] {
	case "challenger":
		if side != "guardian" {
			return pick(m, "role", "text", "created_at", "skipped")
		}
	case "guardian":
		if side != "challenger" {
			return pick(m, "role", "text", "created_at")
		}
	case "views":
		if side == "guardian" {
			return object{"role": "guardian", "text": str(m, "guardian_text"), "created_at": m["created_at"]}
		}
		turn := pick(m, "role", "challenger_text", "created_at")
		for k, v := range publicDerived(m["achieved"]) {
			turn[k] = v
		}
		if side == "both" {
			turn["guardian_text"] = str(m, "guardian_text")
		}
		if unlocked {
			turn["omniscient"] = str(m, "omniscient")
		}
		return turn
	}
	return nil
}
func aligned(old, arts []object, owner bool) []object {
	out := make([]object, len(arts))
	for i, art := range arts {
		card := object{}
		if !owner && i < len(old) {
			for k, v := range old[i] {
				card[k] = v
			}
		}
		if card["cracked"] != true {
			card["name"] = art["name"]
			card["effect"] = art["effect"]
			card["cracked"] = owner
		}
		card["index"] = i + 1
		out[i] = card
	}
	return out
}
func verdict(v any) string {
	switch v {
	case "不能确定":
		return "不确定"
	}
	s, _ := v.(string)
	return s
}
func publicCards(cards []object, showMissing bool) []object {
	result := []object{}
	for _, card := range cards {
		item := pick(card, "index", "cracked")
		if card["cracked"] == true {
			item["name"] = card["name"]
			item["effect"] = card["effect"]
		}
		if showMissing && str(card, "missing") != "" {
			item["missing"] = card["missing"]
		}
		feedback := []object{}
		for _, f := range list(card, "feedback") {
			feedback = append(feedback, object{"text": str(f, "text"), "round": f["round"], "verdict": verdict(f["verdict"])})
		}
		if len(feedback) > 0 {
			item["feedback"] = feedback
		}
		var verifies []object
		for _, v := range list(card, "verifies") {
			verifies = append(verifies, pick(v, "id", "created_at", "round", "cracked", "valid"))
		}
		if len(verifies) > 0 {
			item["verifies"] = verifies
		}
		result = append(result, item)
	}
	return result
}
func publicRounds(rounds []object) []object {
	out := []object{}
	for _, v := range rounds {
		entry := object{"id": str(v, "id"), "challenge_id": str(v, "challenge_id"), "text": str(v, "text"), "attempt": num(v, "attempt"), "status": "complete", "created_at": v["created_at"]}
		if v["status"] != nil {
			entry["status"] = v["status"]
		}
		if reason := str(v, "failure_reason"); reason != "" {
			entry["failure_reason"] = reason
		}
		atoms, matches, comments := []object{}, []object{}, []object{}
		for _, a := range list(v, "atoms") {
			atoms = append(atoms, pick(a, "index", "text", "status"))
		}
		for _, m := range list(v, "matches") {
			item := pick(m, "atom_index", "card_index", "status", "text")
			item["verdict"] = verdict(m["verdict"])
			matches = append(matches, item)
		}
		for _, g := range list(v, "comments") {
			items := []object{}
			for _, a := range list(g, "items") {
				items = append(items, object{"text": str(a, "text"), "verdict": verdict(a["verdict"])})
			}
			comments = append(comments, object{"index": num(g, "index"), "items": items})
		}
		entry["atoms"] = atoms
		entry["matches"] = matches
		entry["comments"] = comments
		out = append(out, entry)
	}
	return out
}
func (s *server) detail(w http.ResponseWriter, r *http.Request, u identity) {
	c, err := loadBattle(r.Context(), s.store.db, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	side := viewSide(c, u.uid)
	if side == "" {
		fail(w, apiError{404, "挑战不存在"})
		return
	}
	unlocked := c["unlocked"] == true && side != "guardian"
	result := pick(c, "id", "roster_id", "status", "is_trial", "created_at", "won")
	if reason := str(obj(c, "derived"), "failure_reason"); reason != "" && (side != "guardian" || reason != "insufficient_points") {
		result["failure_reason"] = reason
	}
	result["viewer_role"] = side
	result["scenario"] = c["scenario_snapshot"]
	result["scenario_id"] = obj(c, "scenario_snapshot")["id"]
	foe := obj(c, "roster_snapshot")
	player := obj(c, "challenger_snapshot")
	result["roster"] = pick(foe, "character_name", "character_bio")
	if side != "challenger" {
		result["roster"] = pick(foe, "character_name", "character_bio", "guidance", "abilities")
	}
	messages := []object{}
	for _, m := range list(c, "messages") {
		if side == "guardian" && m["role"] != "views" {
			continue
		}
		if turn := visibleTurn(m, side, unlocked); turn != nil {
			messages = append(messages, turn)
		}
	}
	result["messages"] = messages
	result["derived"] = publicDerived(c["won"])
	states := object{}
	for k, v := range obj(obj(c, "derived"), "narration_status") {
		if k == "global" && unlocked || k == side || side == "both" && (k == "guardian" || k == "challenger") {
			states[k] = v
		}
	}
	result["narration_status"] = states
	allStates := obj(obj(c, "derived"), "narration_status")
	failedLanes := []string{}
	for _, lane := range lanes {
		if allStates[lane] == "unavailable" && (side == "challenger" || side == "both" || side == "guardian" && lane == "guardian") {
			// Challengers receive failed-lane markers (including hidden
			// guardian failures) without any hidden text.
			failedLanes = append(failedLanes, lane)
		}
	}
	result["failed_lanes"] = failedLanes
	retryable := false
	if side == "challenger" || side == "both" {
		if c["status"] == "failed" {
			retryable = true
		} else if (c["status"] == "won" || c["status"] == "lost") && len(failedLanes) > 0 {
			retryable = true
		}
	}
	result["retryable"] = retryable
	if stage := str(obj(c, "derived"), "failure_stage"); stage != "" {
		result["failure_stage"] = stage
	}
	if side == "guardian" {
		result["viewer_role"] = "owner"
		result["challenger"] = object{"character_name": player["character_name"], "username": c["username"]}
		result["guess_attempts"] = 0
		result["guesses"] = []object{}
	} else {
		p := obj(c, "progress")
		arts := list(foe, "abilities")
		if c["owner_id"] == nil {
			arts, err = rosterArts(r.Context(), s.store.db, str(c, "roster_id"), "")
			if err != nil {
				fail(w, err)
				return
			}
		}
		result["challenger"] = player
		result["god_unlocked"] = unlocked
		result["guess_cards"] = publicCards(aligned(list(p, "cracked_cards"), arts, side == "both"), false)
		result["guesses"] = publicRounds(list(c, "guesses"))
		result["guess_rounds"] = publicRounds(list(p, "guess_rounds"))
		result["guess_credits"] = num(p, "guess_credits")
		for _, k := range strings.Fields("guess_attempts guess_in_flight verify_in_flight") {
			result[k] = c[k]
		}
		if c["verify_in_flight"] != true {
			var reason string
			if err := s.store.db.QueryRow(r.Context(), `SELECT coalesce((SELECT last_error FROM llm_gateway.jobs
				WHERE kind='verify' AND target=$1 AND user_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1),'')`,
				r.PathValue("id"), u.uid).Scan(&reason); err != nil {
				fail(w, err)
				return
			}
			if reason == "budget_exhausted" || reason == "budget_pending" || reason == "insufficient_points" {
				result["verify_failure_reason"] = reason
			}
		}
	}
	writeJSON(w, 200, result)
}
