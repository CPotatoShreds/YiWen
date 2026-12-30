package main

import (
	"context"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"net/http"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"
)

func levelAccess(ctx context.Context, tx pgx.Tx, l object, uid int64) error {
	if l["status"] != "published" {
		return pgx.ErrNoRows
	}
	n := num(l, "level_number")
	if n < 2 {
		return nil
	}
	var passed bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM scenarios s JOIN scenario_roster_progress p ON s.id=p.roster_id WHERE level_number=$1 AND p.challenger_id=$2 AND first_victory_challenges IS NOT NULL)`, n-1, uid).Scan(&passed)
	if err != nil {
		return err
	}
	if !passed {
		return apiError{403, "请先通过上一篇"}
	}
	return nil
}
func summary(l object) object {
	out := pick(l, "id", "name", "subtitle", "introduction", "status")
	out["number"] = l["level_number"]
	return out
}
func cleanText(o object, k string, minLen, maxLen int) bool {
	if o == nil {
		return false
	}
	v, ok := o[k].(string)
	if o[k] != nil && !ok {
		return false
	}
	v = strings.TrimSpace(v)
	o[k] = v
	n := utf8.RuneCountInString(v)
	return n >= minLen && n <= maxLen
}
func validArt(a object) bool {
	return cleanText(a, "name", 1, 10) && cleanText(a, "effect", 1, 50) && cleanText(a, "detail", 0, 500)
}
func validLevel(body object) bool {
	for key, bounds := range map[string][2]int{"name": {1, 30}, "subtitle": {0, 60}, "introduction": {0, 120}, "background": {1, 2000}, "victory_condition": {1, 300}, "character_name": {1, 30}, "character_bio": {0, 500}, "guidance": {0, 1000}} {
		if !cleanText(body, key, bounds[0], bounds[1]) {
			return false
		}
	}
	for _, k := range []string{"rules", "judgement_rules"} {
		entries := values(body[k])
		if len(entries) > 20 {
			return false
		}
		for i, x := range entries {
			text, ok := x.(string)
			text = strings.TrimSpace(text)
			if !ok || text == "" || utf8.RuneCountInString(text) > 500 {
				return false
			}
			entries[i] = text
		}
		body[k] = entries
	}
	arts := list(body, "abilities")
	if len(arts) < 1 || len(arts) > 4 || len(arts) != len(values(body["abilities"])) {
		return false
	}
	for _, a := range arts {
		if !validArt(a) {
			return false
		}
	}
	return true
}

func (s *server) level(w http.ResponseWriter, r *http.Request, u identity) {
	ctx, id := r.Context(), r.PathValue("id")
	admin := strings.HasPrefix(r.URL.Path, "/api/admin/")
	var body object
	publish := strings.HasSuffix(r.URL.Path, "/publish")
	if r.Method != "GET" && !publish && !decode(w, r, &body) {
		return
	}
	code := 200
	var result any
	err := pgx.BeginFunc(ctx, s.store.db, func(tx pgx.Tx) error {
		if id == "" && r.Method == "GET" {
			rows, e := tx.Query(ctx, `
				SELECT to_jsonb(s), p.first_victory_challenges IS NOT NULL,
					coalesce(p.cracked_cards, '[]'::json),
					CASE WHEN $2 OR p.roster_id IS NULL THEN 0 ELSE (
						SELECT count(*) FROM scenario_roster_abilities a WHERE a.roster_id = s.id
					) END
				FROM scenarios s
				LEFT JOIN scenario_roster_progress p ON s.id = p.roster_id AND p.challenger_id = $1
				WHERE level_number IS NOT NULL AND ($2 OR level_number > 0 AND status = 'published')
				ORDER BY level_number, created_at`, u.uid, admin)
			if e != nil {
				return e
			}
			defer rows.Close()
			items := []object{}
			available := true
			for rows.Next() {
				var l object
				var passed bool
				var cards []object
				var abilityCount int
				if e = rows.Scan(&l, &passed, &cards, &abilityCount); e != nil {
					return e
				}
				item := summary(l)
				if !admin {
					item["passed"] = passed
					item["all_cracked"] = allCracked(cards, abilityCount)
					item["available"] = available
					available = passed
				}
				items = append(items, item)
			}
			result = items
			return rows.Err()
		}
		if publish {
			if _, e := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(48116093)"); e != nil {
				return e
			}
		}
		if admin && r.Method != "GET" && !publish && !validLevel(body) {
			return invalid("请检查篇目信息和奇术内容")
		}
		if id == "" {
			id = uuid.NewString()
			code = 201
			hex := strings.ReplaceAll(id, "-", "")
			_, e := tx.Exec(ctx, `INSERT INTO scenarios(id,level_number,created_by,slug,normalized_name,name,subtitle,introduction,background,victory_condition,status) VALUES($1,0,$2,$3,$4,$5,$6,$7,$8,$9,'draft')`, id, u.uid, "level-"+hex, "level:"+hex[:24], body["name"], body["subtitle"], body["introduction"], body["background"], body["victory_condition"])
			if e != nil {
				return e
			}
			if _, e = tx.Exec(ctx, `INSERT INTO scenario_rosters(id,scenario_id,name,character_name,state) VALUES($1,$1,$2,$2,'draft')`, id, body["character_name"]); e != nil {
				return e
			}
		}
		sql := "SELECT to_jsonb(s) FROM scenarios s WHERE id=$1 AND level_number IS NOT NULL"
		if r.Method != "GET" {
			sql += " FOR UPDATE"
		}
		scene, e := one(ctx, tx, sql, id)
		if e != nil {
			return e
		}
		if !admin {
			if e = levelAccess(ctx, tx, scene, u.uid); e != nil {
				return e
			}
		}
		if publish {
			if scene["status"] != "published" {
				scene, e = one(ctx, tx, `UPDATE scenarios AS s SET level_number=(SELECT max(level_number)+1 FROM scenarios),status='published',published_at=now(),updated_at=now() WHERE id=$1 RETURNING to_jsonb(s)`, id)
				if e != nil {
					return e
				}
				if _, e = tx.Exec(ctx, "UPDATE scenario_rosters SET state='published',published_at=now() WHERE id=$1", id); e != nil {
					return e
				}
			}
			result = summary(scene)
			return nil
		}
		arts, e := rosterArts(ctx, tx, id, "")
		if e != nil {
			return e
		}
		if admin && r.Method != "GET" {
			result, e = saveLevel(ctx, tx, scene, body, arts)
			return e
		}
		if !admin && r.Method == "POST" {
			code = 202
			result = object{"status": "accepted"}
			return beginInquiry(ctx, tx, scene, body, arts, u.uid)
		}
		foe, e := one(ctx, tx, "SELECT to_jsonb(r) FROM scenario_rosters r WHERE id=$1", id)
		if e != nil {
			return e
		}
		out := summary(scene)
		result = out
		if admin {
			for k, v := range snapshot(scene) {
				out[k] = v
			}
			for k, v := range pick(foe, "character_name", "character_bio", "guidance") {
				out[k] = v
			}
			out["abilities"] = arts
			return nil
		}
		p, e := one(ctx, tx, "SELECT coalesce((SELECT to_jsonb(p) FROM scenario_roster_progress p WHERE roster_id=$1 AND challenger_id=$2),'{}')", id, u.uid)
		if e != nil {
			return e
		}
		out["scenario"] = snapshot(scene)
		out["passed"] = p["first_victory_challenges"] != nil
		out["roster"] = object{"character_name": foe["character_name"], "character_bio": foe["character_bio"], "ability_count": len(arts), "challenger_win_rate": nil}
		marker := obj(p, "inquiry_job")
		panel := object{"attempts": num(p, "attempts"), "guess_credits": num(p, "guess_credits"), "cracked_cards": publicCards(aligned(list(p, "cracked_cards"), arts, false), true), "guess_rounds": publicRounds(list(p, "guess_rounds")), "needs_refresh": len(list(p, "operations")) > 0 && p["synced_revision"] != scene["ability_revision"], "job": nil, "error": str(marker, "error")}
		if reason := str(marker, "failure_reason"); reason != "" {
			panel["failure_reason"] = reason
		}
		if marker["token"] != nil {
			if num(marker, "expires") > int(time.Now().Unix()) {
				panel["job"] = object{"kind": obj(marker, "operation")["kind"], "done": marker["done"], "total": marker["total"]}
			} else {
				panel["error"] = "询问已中断，请重试。"
			}
		}
		out["my_progress"] = panel
		var runs []object
		e = tx.QueryRow(ctx, `SELECT coalesce(json_agg(h ORDER BY created_at DESC),'[]') FROM (SELECT id,status,is_trial,won,guess_attempts,created_at,finished_at,challenger_snapshot->>'character_name' AS challenger_character_name,challenger_snapshot->>'character_id' AS challenger_character_id,coalesce((SELECT m->>'text' FROM json_array_elements(messages) m WHERE m->>'role'='challenger' LIMIT 1),'') AS strategy,
			coalesce(derived::jsonb->>'failure_reason','') AS failure_reason,
			(status='failed' OR (status IN ('won','lost') AND EXISTS(SELECT 1 FROM jsonb_each_text(coalesce(derived::jsonb->'narration_status','{}'::jsonb)) e WHERE e.value='unavailable'))) AS retryable
			FROM scenario_challenge_runs WHERE roster_id=$1 AND challenger_id=$2) h`, id, u.uid).Scan(&runs)
		out["my_challenges"] = runs
		return e
	})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, code, result)
}

func saveLevel(ctx context.Context, tx pgx.Tx, l, b object, old []object) (object, error) {
	id := str(l, "id")
	arts := list(b, "abilities")
	for i, a := range arts {
		arts[i] = pick(a, "name", "effect", "detail")
	}
	change := !reflect.DeepEqual(arts, old)
	revision := num(l, "ability_revision")
	if change && l["status"] == "published" {
		revision++
	}
	scene, err := one(ctx, tx, `UPDATE scenarios AS s SET name=$2,subtitle=$3,introduction=$4,background=$5,rules=$6,victory_condition=$7,judgement_rules=$8,ability_revision=$9,updated_at=now() WHERE id=$1 RETURNING to_jsonb(s)`, id, b["name"], b["subtitle"], b["introduction"], b["background"], b["rules"], b["victory_condition"], b["judgement_rules"], revision)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `UPDATE scenario_rosters SET name=$2,character_name=$2,character_bio=$3,guidance=$4 WHERE id=$1`, id, b["character_name"], b["character_bio"], b["guidance"])
	if err != nil || !change {
		return summary(scene), err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM scenario_roster_abilities WHERE roster_id=$1", id); err != nil {
		return nil, err
	}
	for i, a := range arts {
		if _, err = tx.Exec(ctx, "INSERT INTO scenario_roster_abilities(roster_id,position,name,effect,detail) VALUES($1,$2,$3,$4,$5)", id, i+1, a["name"], a["effect"], a["detail"]); err != nil {
			return nil, err
		}
	}
	rows, err := tx.Query(ctx, "SELECT to_jsonb(p) FROM scenario_roster_progress p WHERE roster_id=$1 ORDER BY challenger_id FOR UPDATE", id)
	if err != nil {
		return nil, err
	}
	entries, err := pgx.CollectRows(rows, pgx.RowTo[object])
	if err != nil {
		return nil, err
	}
	for _, p := range entries {
		rounds := list(p, "guess_rounds")
		for _, r := range rounds {
			filtered := []object{}
			for _, g := range list(r, "comments") {
				if num(g, "index") <= len(arts) {
					filtered = append(filtered, g)
				}
			}
			r["comments"] = filtered
		}
		marker := p["inquiry_job"]
		if obj(p, "inquiry_job")["token"] != nil {
			marker = object{"error": "奇术已更新，请重新询问。"}
		}
		_, err = tx.Exec(ctx, `UPDATE scenario_roster_progress SET cracked_cards=$3,guess_rounds=$4,inquiry_job=$5,updated_at=now() WHERE roster_id=$1 AND challenger_id=$2`, id, num(p, "challenger_id"), aligned(list(p, "cracked_cards"), arts, false), rounds, marker)
		if err != nil {
			return nil, err
		}
	}
	return summary(scene), nil
}
func beginInquiry(ctx context.Context, tx pgx.Tx, l, b object, arts []object, uid int64) error {
	id := str(l, "id")
	kind := str(b, "kind")
	var text string
	p, err := progress(ctx, tx, id, uid)
	if err == pgx.ErrNoRows || num(obj(p, "inquiry_job"), "expires") > int(time.Now().Unix()) {
		return conflict("请先完成推演或等待当前询问结束")
	}
	if err != nil {
		return err
	}
	if kind != "refresh" && allCracked(list(p, "cracked_cards"), len(arts)) {
		return conflict("当前奇术已全部看破")
	}
	total := 1
	switch kind {
	case "guess":
		text = strings.TrimSpace(str(b, "text"))
		if _, err := newGuessAtoms(text); err != nil {
			return err
		}
		if num(p, "guess_credits") < 1 {
			return apiError{400, "请填写猜测并确认剩余次数"}
		}
	case "verify":
		if len(list(p, "guess_rounds")) == 0 {
			return apiError{400, "请先道出猜测"}
		}
	case "refresh":
		total = len(list(p, "operations"))
		if total == 0 || p["synced_revision"] == l["ability_revision"] {
			return conflict("当前无需刷新")
		}
	default:
		return invalid("询问类型错误")
	}
	token := "inquiry:" + uuid.NewString()
	marker := object{"token": token, "operation": object{"kind": kind, "text": text, "id": uuid.NewString(), "created_at": timestamp()}, "revision": l["ability_revision"], "done": 0, "total": total, "expires": time.Now().Unix() + 1800}
	if _, err = tx.Exec(ctx, "UPDATE scenario_roster_progress SET inquiry_job=$3 WHERE roster_id=$1 AND challenger_id=$2", id, uid, marker); err != nil {
		return err
	}
	return enqueue(ctx, tx, job{ID: token, Kind: "inquiry", Target: id, User: uid, Payload: object{"roster_id": id}})
}
