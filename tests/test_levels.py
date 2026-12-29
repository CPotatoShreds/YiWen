"""篇目入口、权限、结算与询问重放。仅使用独立测试库和替身模型。"""
from uuid import uuid4

from app.main import app
from tests.ai_runtime import AIClient as TestClient
from tests.ai_runtime import wait_for
from tests.test_scenario_domain import _challenge_body, _character, _promote, _user


def test_levels(ai_service):
    with TestClient(app) as c:
        name, user = _user(c, "level")
        c.headers.update(user)
        assert c.get("/api/admin/levels").status_code == 403
        _promote(name)
        assert c.post("/api/llm/credits/check-in").json()["points"] == 130
        character = _character(c, user, "行者")
        data = {"name": "林间试术", "background": "山道", "rules": ["独自面对"], "victory_condition": "达成",
                    "character_name": "悍匪", "abilities": [{"name": "隐术", "effect": "旧答案"}]}
        admin = "/api/admin/levels"
        opening = c.get("/api/levels").json()[0]
        assert opening["number"] == 1 and opening["name"] == "林间遇匪" and opening["available"]
        assert not opening["passed"] and not opening["all_cracked"]
        first = c.post(admin, json=data).json()["id"]
        second = c.post(admin, json={**data, "name": "林间再会"}).json()["id"]
        path = "/api/levels/" + first
        edit = admin + "/" + first
        assert c.get(path).status_code == 404
        assert c.post(edit + "/publish").json()["number"] == 4
        assert c.post(admin + "/" + second + "/publish").json()["number"] == 5
        assert c.get(path).status_code == 403
        opening_path = "/api/levels/" + opening["id"]
        launch = {"character_id": character, "strategy": "", "request_id": str(uuid4())}
        assert c.post(opening_path + "/challenges", json=launch).status_code == 201
        wait_for(lambda: c.get(opening_path).json(), lambda view: view["passed"])
        assert c.get("/api/levels/" + second).status_code == 403
        for level in c.get("/api/levels").json()[1:3]:
            assert not c.get("/api/auth/me").json()["volumes_unlocked"]
            assert c.get("/api/scenarios").status_code == 403
            assert c.get("/api/auth/me/records").json()["my_challenges"] == []
            assert c.post("/api/scenario-rosters/" + first + "/challenges", json=_challenge_body(character)).status_code == 403
            entry = "/api/levels/" + level["id"]
            assert c.post(entry + "/challenges", json=_challenge_body(character)).status_code == 201
            wait_for(lambda: c.get(entry).json(), lambda view: view["passed"])
        assert c.get("/api/auth/me").json()["volumes_unlocked"]
        assert "封喉卷" in c.get("/api/scenarios").text
        assert first not in c.get("/api/scenarios").text
        assert c.get("/api/scenarios/" + first).status_code == 404
        assert c.get("/api/admin/scenarios/" + first).status_code == 404
        assert c.get("/api/scenario-rosters/" + first).status_code == 404
        assert "隐术" not in c.get(path).text

        def start():
            body = {"character_id": character, "strategy": "", "request_id": str(uuid4())}
            assert c.post("/api/scenario-rosters/" + first + "/challenges", json=body).status_code == 404
            if not c.get(path).json()["passed"]:
                assert c.post("/api/levels/" + second + "/challenges", json=body).status_code == 403
            r = c.post(path + "/challenges", json=body)
            assert r.status_code == 201, r.text
            assert not r.json()["is_trial"]
            assert c.post(path + "/challenges", json=body).json()["id"] == r.json()["id"]
            return r.json()["id"]

        def panel():
            return c.get(path).json()["my_progress"]

        ai_service.outcome = "failed"
        try:
            run = start()
            wait_for(panel, lambda p: p["guess_credits"] == 3)
        finally:
            ai_service.outcome = "achieved"
        assert panel()["guess_credits"] == 3
        assert c.get("/api/levels/" + second).status_code == 403
        start()
        wait_for(panel, lambda p: p["guess_credits"] == 6)
        assert c.get("/api/levels/" + second).status_code == 200
        assert panel()["guess_credits"] == 6
        detail = "/api/scenario-challenges/" + run
        assert not c.get(detail).json()["god_unlocked"]
        assert c.post(detail + "/guess", json={"text": "绕过"}).status_code == 409

        def send(kind, finish=True):
            r = c.post(path + "/inquiries", json={"kind": kind, "text": "重复的问题"})
            assert r.status_code == 202, r.text
            if finish:
                wait_for(panel, lambda p: not p["job"])

        for text in ["字" * 1001, "甲，" * 33]:
            assert c.post(path + "/inquiries", json={"kind": "guess", "text": text}).status_code == 422
        assert panel()["guess_credits"] == 6 and not panel()["job"]
        send("guess")
        send("verify")
        first_check = panel()["cracked_cards"][0]["verifies"][0]
        assert first_check["id"] and first_check["created_at"] and first_check["round"] == 1
        assert panel()["guess_rounds"][0]["created_at"]
        assert c.get(detail).json()["god_unlocked"]
        catalog = next(item for item in c.get("/api/levels").json() if item["id"] == first)
        assert catalog["passed"] and catalog["all_cracked"]
        assert panel()["guess_credits"] == 5
        assert c.put(edit, json={**data, "background": "新背景"}).is_success
        assert not panel()["needs_refresh"]
        data["abilities"] = [{"name": "新术", "effect": "新答案"}, {"name": "新增", "effect": "未揭示"}]
        assert c.put(edit, json=data).is_success
        assert panel()["needs_refresh"]
        cards = panel()["cracked_cards"]
        assert len(cards) == 2 and cards[0]["effect"] == "旧答案" and "name" not in cards[1]
        assert not next(item for item in c.get("/api/levels").json() if item["id"] == first)["all_cracked"]
        assert c.get(detail).json()["scenario"]["background"] == "山道"
        assert c.get(detail).json()["god_unlocked"]
        later = start()
        assert not c.get("/api/scenario-challenges/" + later).json()["god_unlocked"]
        wait_for(panel, lambda p: p["guess_credits"] == 8)
        send("guess")
        before = panel()
        ai_service.fail_lanes.add("PairMatch")
        try:
            send("refresh")
            assert panel()["error"] and panel()["cracked_cards"] == before["cracked_cards"]
        finally:
            ai_service.fail_lanes.discard("PairMatch")
        send("refresh")
        assert panel()["guess_credits"] == 7
        assert not panel()["needs_refresh"]
        assert panel()["cracked_cards"][0]["effect"] == "新答案"
        assert all(card["verifies"][0]["id"] == first_check["id"] and card["verifies"][0]["created_at"] == first_check["created_at"]
                   for card in panel()["cracked_cards"])
        data["abilities"].pop()
        assert c.put(edit, json=data).is_success
        assert len(panel()["cracked_cards"]) == 1
        send("refresh", finish=False)
        data["abilities"][0]["effect"] = "再次改变"
        assert c.put(edit, json=data).is_success
        assert panel()["needs_refresh"] and not panel()["job"]
        assert c.get(path).json()["passed"]
        assert c.get(detail).json()["god_unlocked"]
