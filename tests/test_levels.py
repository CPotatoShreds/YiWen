"""关卡入口、权限、结算与询问重放。仅使用独立测试库和替身模型。"""
import asyncio
import os
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import psycopg
from fastapi.testclient import TestClient
from psycopg.types.json import Json

from app.main import app
from app.services.scenario import flows, inquiries
from tests.test_scenario_domain import _character, _promote, _user


def sql(query, *args):
    with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
        db.execute(query, args)


def settle(key, won):
    sql("UPDATE scenario_challenge_runs SET derived=%s, deduction_json=%s, deduction_text='全文' WHERE id=%s",
        Json({"scenario_job": {"claimed_at": "test"}, "narration_done": True,
              "narration_texts": {"challenger": "行迹", "guardian": "对手私密"}}),
        Json({"outcome": "achieved" if won else "failed"}), key)
    asyncio.run(flows._settle_if_ready(UUID(key), AsyncMock(), "test"))


def test_levels():
    with TestClient(app) as c, patch("app.api.routes.scenario_domain.enqueue_scenario_job", AsyncMock()), \
            patch("app.api.routes.levels.dispatch", new_callable=AsyncMock) as dispatch:
        name, user = _user(c, "level")
        c.headers.update(user)
        assert c.get("/api/admin/levels").status_code == 403
        _promote(name)
        with patch("app.api.routes.creator.ensure_ability_understanding", AsyncMock()):
            character = _character(c, user, "行者")
        data = dict(name="山道遇匪", background="山道", rules=["独自面对"], victory_condition="达成",
                    character_name="悍匪", abilities=[dict(name="隐术", effect="旧答案")])
        admin = "/api/admin/levels"
        first = c.post(admin, json=data).json()["id"]
        second = c.post(admin, json={**data, "name": "第二关"}).json()["id"]
        path = "/api/levels/" + first
        edit = admin + "/" + first
        assert c.get(path).status_code == 404
        assert c.post(edit + "/publish").json()["number"] == 1
        assert c.post(admin + "/" + second + "/publish").json()["number"] == 2
        assert c.get("/api/levels/" + second).status_code == 403
        assert first not in c.get("/api/scenarios").text
        assert c.get("/api/scenarios/" + first).status_code == 404
        assert c.get("/api/admin/scenarios/" + first).status_code == 404
        assert c.get("/api/scenario-rosters/" + first).status_code == 404
        assert "隐术" not in c.get(path).text
        assert c.get("/api/me/tutorial").status_code == 404

        def start():
            body = dict(character_id=character, strategy="", request_id=str(uuid4()))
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

        run = start()
        settle(run, False)
        assert panel()["guess_credits"] == 3
        assert c.get("/api/levels/" + second).status_code == 403
        settle(start(), True)
        assert c.get("/api/levels/" + second).status_code == 200
        assert panel()["guess_credits"] == 6
        detail = "/api/scenario-challenges/" + run
        assert not c.get(detail).json()["god_unlocked"]
        assert c.post(detail + "/guess", json={"text": "绕过"}).status_code == 409
        calls = []

        async def match(**kw):
            calls.append(("guess", kw["abilities"][0]["effect"]))
            return [dict(card_index=i, text=kw["items"][0], verdict="是", status="complete")
                    for i, card in enumerate(kw["cards"], 1) if not card.get("cracked")]

        async def verify(**kw):
            calls.append(("verify", len(kw["history"])))
            kw["cards"][0]["cracked"] = True

        def send(kind, finish=True):
            payload = dict(kind=kind, text="重复的问题")
            r = c.post(path + "/inquiries", json=payload)
            assert r.status_code == 202, r.text
            assert c.post(path + "/inquiries", json=payload).status_code == 409
            args = dispatch.await_args.args[1:]
            if finish:
                asyncio.run(inquiries.run_inquiry(*args))
            return args

        with patch.object(inquiries, "run_guess_matching", match), patch.object(inquiries, "run_guess_verification", verify):
            send("guess")
            send("verify")
            assert c.get(detail).json()["god_unlocked"]
            assert panel()["guess_credits"] == 5
            assert c.put(edit, json={**data, "background": "新背景"}).is_success
            assert not panel()["needs_refresh"]
            data["abilities"] = [dict(name="新术", effect="新答案"), dict(name="新增", effect="未揭示")]
            assert c.put(edit, json=data).is_success
            assert panel()["needs_refresh"]
            cards = panel()["cracked_cards"]
            assert len(cards) == 2 and cards[0]["effect"] == "旧答案" and "name" not in cards[1]
            assert c.get(detail).json()["scenario"]["background"] == "山道"
            assert c.get(detail).json()["god_unlocked"]
            later = start()
            assert not c.get("/api/scenario-challenges/" + later).json()["god_unlocked"]
            send("guess")
            assert calls[-1] == ("guess", "新答案")
            before = panel()
            with patch.object(inquiries, "run_guess_matching", side_effect=RuntimeError("offline")):
                send("refresh")
            assert panel()["error"] and panel()["cracked_cards"] == before["cracked_cards"]
            calls.clear()
            send("refresh")
            assert calls == [("guess", "新答案"), ("verify", 1), ("guess", "新答案")]
            assert panel()["guess_credits"] == 4
            assert not panel()["needs_refresh"]
            assert panel()["cracked_cards"][0]["effect"] == "新答案"
            data["abilities"].pop()
            assert c.put(edit, json=data).is_success
            assert len(panel()["cracked_cards"]) == 1
            pending = send("refresh", finish=False)
            data["abilities"][0]["effect"] = "再次改变"
            assert c.put(edit, json=data).is_success
            asyncio.run(inquiries.run_inquiry(*pending))
            assert panel()["needs_refresh"] and not panel()["job"]
            assert c.get(path).json()["passed"]
            assert c.get(detail).json()["god_unlocked"]
