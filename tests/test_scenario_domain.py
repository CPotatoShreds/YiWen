import json
import os
from uuid import uuid4

import psycopg
import pytest

from app.main import app
from tests.ai_runtime import AIClient as TestClient
from tests.ai_runtime import wait_for

pytestmark = pytest.mark.usefixtures("ai_service")


def _user(client: TestClient, prefix: str) -> tuple[str, dict]:
    name = f"{prefix}_{uuid4().hex[:8]}"
    assert client.post("/api/auth/register", json={"username": name,"password": "secret123"}).status_code == 201
    token = client.post("/api/auth/login", json={"username": name,"password": "secret123"}).json()["access_token"]
    return name, {"Authorization": f"Bearer {token}"}


def _volume_user(client, prefix):
    name, headers = _user(client, prefix)
    with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
        db.execute("""INSERT INTO scenario_roster_progress(roster_id, challenger_id, attempts, first_victory_challenges)
                      SELECT s.id, u.id, 1, 1 FROM scenarios s CROSS JOIN users u
                      WHERE s.level_number BETWEEN 1 AND 3 AND u.username=%s""", (name,))
    return name, headers


def _character(client: TestClient, headers: dict, name: str) -> str:
    ability = client.post("/api/creator/abilities", headers=headers, json={"name": f"术{name}", "effect": "留下可观察痕迹"}).json()
    character = client.post("/api/creator/characters", headers=headers, json={"name": name, "bio": "擅长追踪"}).json()
    response = client.put(
        f"/api/creator/characters/{character['id']}",
        headers=headers,
        json={"name": name, "bio": "擅长追踪", "ability_ids": [ability["id"]]},
    )
    assert response.status_code == 200, response.text
    return character["id"]


def _challenge_body(character_id: str, strategy: str = "") -> dict:
    return {"character_id": character_id, "strategy": strategy, "request_id": str(uuid4())}


def _promote(name: str) -> None:
    with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
        db.execute("UPDATE users SET role='admin' WHERE username=%s", (name,))
        db.commit()


def _scenario_payload(name: str) -> dict:
    return {
        "name": name,
        "subtitle": "见招拆招",
        "introduction": "正面对决，击溃对手",
        "background": "双方在结界中展开对决",
        "rules": ["不得离开结界"],
        "victory_condition": "让对方失去战斗能力",
        "judgement_rules": ["双方皆失去战斗能力判定为失败"],
    }


def test_roster_is_public_and_author_trial_is_excluded_from_stats():
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "scadm")
        assert client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("追捕")).status_code == 403
        _promote(admin_name)
        admin = {"Authorization": admin["Authorization"]}
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("追捕"))
        assert scenario.status_code == 201, scenario.text
        assert scenario.json()["subtitle"] == "见招拆招"
        assert scenario.json()["rules"] == ["不得离开结界"]
        assert scenario.json()["judgement_rules"] == ["双方皆失去战斗能力判定为失败"]
        assert scenario.json()["slug"] == "zhui-bu"
        assert client.post(f"/api/admin/scenarios/{scenario.json()['id']}/publish", headers=admin).status_code == 200
        _, author = _volume_user(client, "scauth")
        character_id = _character(client, author, "清风")
        roster = client.post(f"/api/creator/scenarios/{scenario.json()['id']}/rosters", headers=author, json={"character_id": character_id, "guidance": "沿着脚印追踪"})
        assert roster.status_code == 201, roster.text
        assert "kind" not in roster.json()
        assert client.get(f"/api/scenarios/{scenario.json()['id']}/rosters").json()[0]["id"] == roster.json()["id"]
        assert client.get(f"/api/scenarios/{scenario.json()['slug']}").json()["id"] == scenario.json()["id"]
        assert client.get(f"/api/scenarios/{scenario.json()['slug']}/rosters").json()[0]["id"] == roster.json()["id"]
        challenge = client.post(f"/api/scenario-rosters/{roster.json()['id']}/challenges", headers=author, json=_challenge_body(character_id))
        assert challenge.status_code == 201, challenge.text
        # 编号降级为内部序号：不下发，标识改由 created_at 承担
        assert "challenge_number" not in challenge.json()
        assert challenge.json()["created_at"]
        challenge_detail = client.get(f"/api/scenario-challenges/{challenge.json()['id']}", headers=author)
        assert challenge_detail.status_code == 200, challenge_detail.text
        assert challenge_detail.json()["scenario"]["rules"] == ["不得离开结界"]
        assert challenge_detail.json()["scenario"]["judgement_rules"] == ["双方皆失去战斗能力判定为失败"]
        public_roster = client.get(f"/api/scenarios/{scenario.json()['id']}/rosters").json()[0]
        assert public_roster["challenge_count"] == 0
        assert public_roster["challenger_win_rate"] is None


def test_challenge_submits_strategy_and_starts_asynchronously():
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "streamadm")
        _promote(admin_name)
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("流式追捕")).json()
        assert client.post(f"/api/admin/scenarios/{scenario['id']}/publish", headers=admin).status_code == 200
        _, author = _volume_user(client, "streamusr")
        character_id = _character(client, author, "流影")
        roster = client.post(f"/api/creator/scenarios/{scenario['id']}/rosters", headers=author, json={"character_id": character_id, "guidance": "沿着脚印追踪"}).json()

        assert client.post("/api/llm/credits/check-in", headers=author).is_success
        path = f"/api/scenario-rosters/{roster['id']}/challenges"
        body = _challenge_body(character_id, "翻墙越过城门")
        assert client.post(path, headers=author, json={"character_id": character_id}).status_code == 422
        assert client.post(path, headers=author, json={**body, "strategy": "字" * 1001}).status_code == 422
        assert client.post(path, headers=author, json={**body, "strategy": ["无效"]}).status_code == 422
        started = client.post(path, headers=author, json=body)
        assert started.status_code == 201 and started.json()["status"] == "resolving"
        detail = client.get(f"/api/scenario-challenges/{started.json()['id']}", headers=author).json()
        assert detail["status"] in {"resolving", "won"}
        assert detail["messages"][0]["text"] == body["strategy"]


def test_roster_detail_scopes_history_and_progress_to_viewer():
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "detailadm")
        _promote(admin_name)
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("详情追捕")).json()
        assert client.post(f"/api/admin/scenarios/{scenario['id']}/publish", headers=admin).status_code == 200
        _, author = _volume_user(client, "dauthor")
        challenger_name, challenger = _volume_user(client, "dchallenger")
        author_character = _character(client, author, "守风")
        challenger_character = _character(client, challenger, "逐影")
        roster = client.post(f"/api/creator/scenarios/{scenario['id']}/rosters", headers=author, json={"character_id": author_character, "guidance": "沿脚印追踪"}).json()
        run = client.post(f"/api/scenario-rosters/{roster['id']}/challenges", headers=challenger, json=_challenge_body(challenger_character)).json()
        detail = client.get(f"/api/scenarios/{scenario['id']}/rosters/{roster['id']}", headers=challenger)
        assert detail.status_code == 200, detail.text
        assert detail.json()["viewer_role"] == "challenger"
        assert [item["id"] for item in detail.json()["my_challenges"]] == [run["id"]]
        # 作者侧不再有「他人来打」的汇总列表：这条数据通路是挑战者策略原文唯一的越权载体，已整块移除
        assert "owner_challenges" not in detail.json()
        assert "next_cursor" not in detail.json()
        owner_detail = client.get(f"/api/scenarios/{scenario['id']}/rosters/{roster['id']}", headers=author)
        assert owner_detail.status_code == 200, owner_detail.text
        assert owner_detail.json()["viewer_role"] == "owner"
        # 作者在这个页面上只能看到自己发起的对局（这条数据里是零），看不到别人那一局
        assert owner_detail.json()["my_challenges"] == []
        assert "owner_challenges" not in owner_detail.json()
        assert "next_cursor" not in owner_detail.json()
        assert client.get(f"/api/scenarios/{scenario['id']}/rosters/{run['id']}", headers=challenger).status_code == 404

        # Simulate an existing player with a historical battle but only two level victories.
        with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
            db.execute("""UPDATE scenario_roster_progress SET first_victory_challenges=NULL
                          WHERE roster_id=(SELECT id FROM scenarios WHERE level_number=3)
                          AND challenger_id=(SELECT id FROM users WHERE username=%s)""", (challenger_name,))
        assert client.get("/api/scenarios", headers=challenger).status_code == 403
        assert client.get(f"/api/creator/scenarios/{scenario['id']}/rosters", headers=challenger).status_code == 403
        archive = client.get("/api/auth/me/records", headers=challenger).json()
        assert [row["id"] for row in archive["my_challenges"]] == [run["id"]]
        assert client.get("/api/auth/me/records", headers=author).json()["my_challenges"] == []
        saved = f"/api/scenario-challenges/{run['id']}"
        assert client.get(saved, headers=challenger).is_success
        assert client.post(saved + "/retry", headers=challenger).status_code == 403
        assert client.post(saved + "/guess", headers=challenger, json={"text": "追踪"}).status_code == 403


def test_scenario_slug_uses_a_short_suffix_on_collision():
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "slugadm")
        _promote(admin_name)
        first = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("山 河")).json()
        second = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("山-河")).json()

        assert first["slug"] == "shan-he"
        assert second["slug"].startswith("shan-he-")
        assert len(second["slug"].rsplit("-", 1)[1]) == 8


def test_roster_detail_gives_author_every_card_as_known():
    """作者看自己的刻印：卡面恒为已知——判据是"你是这套刻印的作者"，不是看破进度，也不看试炼标记。"""
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "ownadm")
        _promote(admin_name)
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("自识卷"))
        assert scenario.status_code == 201, scenario.text
        assert client.post(f"/api/admin/scenarios/{scenario.json()['id']}/publish", headers=admin).status_code == 200
        _, author = _volume_user(client, "ownauthor")
        guardian = _character(client, author, "守风")
        roster = client.post(
            f"/api/creator/scenarios/{scenario.json()['id']}/rosters",
            headers=author,
            json={"character_id": guardian, "guidance": "守着"},
        )
        assert roster.status_code == 201, roster.text

        # 作者一次挑战都没发起过，也不该看到"未看破"
        detail = client.get(f"/api/scenarios/{scenario.json()['slug']}/rosters/{roster.json()['id']}", headers=author)
        assert detail.status_code == 200, detail.text
        assert detail.json()["viewer_role"] == "owner"
        cards = detail.json()["my_progress"]["cracked_cards"]
        assert cards and all(card["cracked"] and card["name"] for card in cards)

        # 旁人同一份刻印仍是未看破（没有进度就没有卡面）
        _, stranger = _volume_user(client, "ownother")
        other = client.get(f"/api/scenarios/{scenario.json()['slug']}/rosters/{roster.json()['id']}", headers=stranger)
        assert other.status_code == 200, other.text
        assert other.json()["viewer_role"] == "challenger"
        assert other.json()["my_progress"] is None


def test_roster_snapshot_and_revision_keep_ability_at_input_limits():
    long_name, long_effect, long_detail = "术" * 10, "效" * 50, "理" * 500
    with TestClient(app) as client:
        admin_name, admin = _volume_user(client, "wddadm")
        _promote(admin_name)
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("刻印长文二"))
        assert scenario.status_code == 201, scenario.text
        assert client.post(f"/api/admin/scenarios/{scenario.json()['id']}/publish", headers=admin).status_code == 200

        _, author = _volume_user(client, "wdaauth")
        ability = client.post("/api/creator/abilities", headers=author, json={"name": long_name, "effect": long_effect, "detail": long_detail}).json()
        character = client.post("/api/creator/characters", headers=author, json={"name": "归元客", "bio": "写得长"}).json()
        assert client.put(
            f"/api/creator/characters/{character['id']}",
            headers=author,
            json={"name": "归元客", "bio": "写得长", "ability_ids": [ability["id"]]},
        ).status_code == 200

        roster = client.post(
            f"/api/creator/scenarios/{scenario.json()['id']}/rosters",
            headers=author,
            json={"character_id": character["id"], "guidance": "守着"},
        )
        assert roster.status_code == 201, roster.text
        with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
            snapshot = db.execute(
                "SELECT name, effect, detail FROM scenario_roster_abilities WHERE roster_id=%s ORDER BY position",
                (roster.json()["id"],),
            ).fetchall()
            revision = db.execute(
                "SELECT a.name, a.effect, a.detail FROM scenario_roster_revision_abilities a"
                " JOIN scenario_roster_revisions r ON r.id = a.revision_id"
                " WHERE r.roster_id=%s ORDER BY a.position",
                (roster.json()["id"],),
            ).fetchall()
        assert snapshot == [(long_name, long_effect, long_detail)]
        assert revision == [(long_name, long_effect, long_detail)]


def test_roster_requires_session_and_member_export_follows_visibility():
    with TestClient(app) as client, TestClient(app) as anonymous:
        admin_name, admin = _volume_user(client, "viewadm")
        _promote(admin_name)
        scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("公开视图")).json()
        assert client.post(f"/api/admin/scenarios/{scenario['id']}/publish", headers=admin).status_code == 200
        _, author = _volume_user(client, "viewauthor")
        character = _character(client, author, "藏锋")
        roster = client.post(f"/api/creator/scenarios/{scenario['id']}/rosters", headers=author,
                             json={"character_id": character, "guidance": "作者私有策略"}).json()
        nested = f"/api/scenarios/{scenario['slug']}/rosters/{roster['id']}"
        challenges = f"/api/scenario-rosters/{roster['id']}/challenges"
        for path in ("/api/scenarios", f"/api/scenarios/{scenario['slug']}",
                     f"/api/scenarios/{scenario['slug']}/rosters", nested):
            assert anonymous.get(path).status_code == 401
        _, challenger = _volume_user(client, "viewchall")
        author_path = f"/api/creator/scenarios/rosters/{roster['id']}"
        admin_path = f"/api/admin/scenarios/{scenario['id']}/rosters"
        assert client.get(author_path, headers=author).json()["guidance"] == "作者私有策略"
        assert client.get(author_path, headers=challenger).status_code == 404
        assert client.get(admin_path, headers=admin).json()[0]["guidance"] == "作者私有策略"
        assert client.get(admin_path, headers=challenger).status_code == 403
        assert "作者私有策略" not in client.get(nested, headers=admin).text
        for path in (nested, f"/api/scenarios/{scenario['slug']}/rosters"):
            response = client.get(path, headers=challenger)
            assert response.is_success and "作者私有策略" not in response.text and "guidance" not in response.text
        other_character = _character(client, challenger, "听风")
        payload = _challenge_body(other_character)
        assert anonymous.post(challenges, json=payload).status_code == 401
        run = client.post(challenges, headers=challenger, json=payload).json()["id"]
        messages = [{"role": "views", "challenger_text": "己方行迹", "guardian_text": "对侧叙述", "omniscient": "全局密文"}]
        wait_for(lambda: client.get(f"/api/scenario-challenges/{run}", headers=challenger).json(),
                 lambda state: state["status"] == "won")
        with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
            db.execute("UPDATE scenario_challenge_runs SET messages=%s WHERE id=%s", (json.dumps(messages), run))
        detail = client.get(f"/api/scenario-challenges/{run}", headers=challenger).json()
        export = client.get("/api/auth/me/export", headers=challenger)
        assert export.status_code == 200
        assert export.json()["challenges"][0]["messages"] == detail["messages"]
        assert "对侧叙述" not in export.text and "全局密文" not in export.text
        assert "作者私有策略" not in export.text and "guidance" not in detail["roster"]
        assert client.post(f"/api/admin/scenarios/{scenario['id']}/delete", headers=admin).status_code == 200
        assert client.get(nested, headers=challenger).status_code == 404
        assert client.post(challenges, headers=challenger, json=_challenge_body(other_character)).status_code == 404


@pytest.mark.parametrize(("trial", "repair"), [
    (True, False), (False, False), (False, True), (False, "no_visible_text"),
    (False, "budget_exhausted"),
])
def test_go_battle_privacy_and_atomic_settlement(ai_service, trial, repair):
    with TestClient(app) as client:
        name, owner = _volume_user(client, "trial")
        _promote(name)
        scene = client.post("/api/admin/scenarios", headers=owner, json=_scenario_payload("观局" + uuid4().hex[:5])).json()
        assert client.post(f"/api/admin/scenarios/{scene['id']}/publish", headers=owner).is_success
        guardian = _character(client, owner, "影")
        roster = client.post(f"/api/creator/scenarios/{scene['id']}/rosters", headers=owner,
                             json={"character_id": guardian, "guidance": "隐藏策略"}).json()
        player = owner if trial else _volume_user(client, "chall")[1]
        assert client.post("/api/llm/credits/check-in", headers=player).is_success
        actor = _character(client, player, "星")
        path = f"/api/scenario-rosters/{roster['id']}/challenges"
        body = {"character_id": actor, "strategy": "翻墙", "request_id": str(uuid4())}
        detail = "/api/scenario-challenges/" + body["request_id"]
        if repair == "budget_exhausted":
            dsn = os.environ["DATABASE_URL"].replace("+asyncpg", "")
            with psycopg.connect(dsn, autocommit=True) as db:
                day = db.execute("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date").fetchone()[0]
                db.execute("""INSERT INTO llm_gateway.budgets(day,bucket,consumed)
                    VALUES (%s,'platform_tokens:0',1000000000)
                    ON CONFLICT (day,bucket) DO UPDATE
                    SET consumed=llm_gateway.budgets.consumed+1000000000""", (day,))
                try:
                    start = client.post(path, json=body, headers=player)
                    assert start.status_code == 201, start.text
                    with client.stream("GET", detail + "/stream", headers=player) as stream:
                        event = next(json.loads(line[6:]) for line in stream.iter_lines() if line.startswith("data: {"))
                    assert event["status"] == "failed" and event["failure_reason"] == "budget_exhausted"
                    assert event["message"] == "平台日额度已耗尽"
                    state = client.get(detail, headers=player).json()
                    assert (state["status"], state["failure_reason"]) == ("failed", "budget_exhausted")
                    assert db.execute("SELECT count(*) FROM llm_gateway.attempts WHERE action_id=%s",
                                      ("battle:" + body["request_id"],)).fetchone() == (0,)
                finally:
                    db.execute("UPDATE llm_gateway.budgets SET consumed=consumed-1000000000 WHERE day=%s AND bucket='platform_tokens:0'", (day,))
            return
        if repair == "no_visible_text":
            # Other viewers' successful text does not trigger the payer's debit.
            ai_service.fail_lanes.add("challenger")
        elif repair:
            ai_service.fail_lane = "global"
        start = client.post(path, json=body, headers=player)
        assert start.status_code == 201, start.text
        assert client.post(path, json={**body, "character_id": actor.upper()}, headers=player).json()["id"] == body["request_id"]
        assert client.post(path, json={**body, "strategy": "爬树"}, headers=player).status_code == 409
        stream = client.get(detail + "/stream", headers=player)
        assert "event: done" in stream.text, stream.text
        assert ("omniscient" in stream.text) == trial
        def get():
            return client.get(detail, headers=player).json()
        state = get()
        assert state["won"] and state["god_unlocked"] == trial
        assert state["is_trial"] == trial and state["guess_credits"] == (0 if trial else 3)
        with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
            key = "battle:" + body["request_id"]
            wait_for(lambda: db.execute("SELECT finished FROM llm_gateway.actions WHERE id=%s", (key,)).fetchone(), lambda row: row and row[0])
            repaired = db.execute("SELECT step FROM llm_gateway.attempts WHERE action_id=%s AND step LIKE 'repair:%%'", (key,)).fetchall()
            assert repaired == []
            row = db.execute("""SELECT adjudication_json, a.finished, a.held, a.points FROM scenario_challenge_runs c
                JOIN llm_gateway.actions a ON a.id='battle:' || c.id WHERE c.id=%s""", (body["request_id"],)).fetchone()
            assert row[0]["strategy"] == "翻墙" and row[0]["source"] == "jev"
            assert row[1:] == (True, 0, 0 if repair == "no_visible_text" else 1)
        if repair == "no_visible_text":
            ai_service.fail_lanes.clear()
            assert not get()["messages"][-1]["challenger_text"]
            assert state["narration_status"]["challenger"] == "unavailable"
            return
        assert state["narration_status"]["challenger"] == "ready"
        if trial:
            assert state["narration_status"] == {"global": "ready", "challenger": "ready", "guardian": "ready"}
        if trial:
            assert state["messages"][-1]["guardian_text"] and state["messages"][-1]["omniscient"]
            return
        assert "隐藏策略" not in str(state) + stream.text and "guardian_text" not in stream.text
        nested = f"/api/scenarios/{scene['slug']}/rosters/{roster['id']}"
        guardian_view = client.get(detail, headers=owner)
        assert guardian_view.status_code == 200 and "翻墙" not in guardian_view.text
        assert "omniscient" not in guardian_view.text and "challenger_text" not in guardian_view.text
        for text in ["字" * 1001, "甲，" * 33]:
            assert client.post(detail + "/guess", headers=player, json={"text": text}).status_code == 422
        guess_credits = 3
        assert get()["guess_credits"] == guess_credits
        if not repair:
            second = client.post(path, json=_challenge_body(actor), headers=player)
            assert second.status_code == 201, second.text
            second_detail = "/api/scenario-challenges/" + second.json()["id"]
            wait_for(
                lambda: client.get(second_detail, headers=player).json(),
                lambda view: view["status"] == "won",
            )
            guess_credits += 3
            assert get()["guess_credits"] == guess_credits
            ai_service.pause_lane = "PairMatch"
            ai_service.resume.clear()
            ai_service.fail_lanes.add("PairMatch")
            try:
                failed = client.post(detail + "/guess", headers=player, json={"text": "先听"}).json()
                assert client.get(nested, headers=player).json()["my_progress"]["job"] == {
                    "kind": "guess", "challenge_id": body["request_id"],
                }
                concurrent = client.post(second_detail + "/guess", headers=player, json={"text": "重试"})
                assert concurrent.status_code == 409 and "正在进行" in concurrent.text
                ai_service.resume.set()
                rejected = wait_for(get, lambda x: not x["guess_in_flight"])
                assert rejected["guess_credits"] == guess_credits
                assert rejected["guess_rounds"][-1]["id"] == failed["round_id"]
                assert rejected["guess_rounds"][-1]["status"] == "failed"
                assert not rejected["guess_rounds"][-1]["comments"]
            finally:
                ai_service.resume.set()
                ai_service.pause_lane = None
                ai_service.fail_lanes.clear()
        assert client.post(detail + "/guess", headers=player, json={"text":"观察，追踪"}).status_code == 202
        state = wait_for(get, lambda x: not x["guess_in_flight"])
        assert state["guess_credits"] == guess_credits - 1
        assert len(state["guess_rounds"][-1]["matches"]) == 2
        assert "隐藏分析" not in str(state)
        verification = client.post(detail + "/guess/verify", headers=player)
        assert verification.status_code == 202
        state = wait_for(get, lambda x: not x["verify_in_flight"])
        assert state["god_unlocked"] and state["messages"][-1]["omniscient"]
        progress = client.get(nested, headers=player).json()["my_progress"]
        assert not progress["job"]
        check = progress["cracked_cards"][0]["verifies"][-1]
        assert check == state["guess_cards"][0]["verifies"][-1]
        assert check["id"] == verification.json()["verification_id"] and check["created_at"]
        assert check["valid"] and check["cracked"] and "missing" not in check
        assert "隐藏策略" not in str(state) + str(progress) + client.get("/api/auth/me/export", headers=player).text


def _battle_fixture(client: TestClient, prefix: str):
    admin_name, admin = _volume_user(client, prefix + "adm")
    _promote(admin_name)
    scenario = client.post("/api/admin/scenarios", headers=admin, json=_scenario_payload("重试" + uuid4().hex[:5])).json()
    assert client.post(f"/api/admin/scenarios/{scenario['id']}/publish", headers=admin).is_success
    _, owner = _volume_user(client, prefix + "own")
    guardian = _character(client, owner, "影")
    roster = client.post(
        f"/api/creator/scenarios/{scenario['id']}/rosters",
        headers=owner,
        json={"character_id": guardian, "guidance": "隐藏策略"},
    ).json()
    _, player = _volume_user(client, prefix + "pl")
    assert client.post("/api/llm/credits/check-in", headers=player).is_success
    actor = _character(client, player, "星")
    return scenario, owner, player, roster, actor


def _start_run(client: TestClient, path: str, player: dict, actor: str, strategy: str = "翻墙") -> str:
    body = {"character_id": actor, "strategy": strategy, "request_id": str(uuid4())}
    response = client.post(path, json=body, headers=player)
    assert response.status_code == 201, response.text
    return body["request_id"]


def _attempts(db, action: str):
    return db.execute(
        "SELECT node, step, number, accepted, state FROM llm_gateway.attempts WHERE action_id=%s ORDER BY created_at, node, step, number",
        (action,),
    ).fetchall()


def test_decision_fallback_and_retry_reuses_completed_stages(ai_service):
    with TestClient(app) as client:
        scenario, _, player, roster, actor = _battle_fixture(client, "fb")
        path = f"/api/scenario-rosters/{roster['id']}/challenges"
        previous = ai_service.decisions
        try:
            ai_service.decisions = False
            run = _start_run(client, path, player, actor)
            detail = f"/api/scenario-challenges/{run}"
            state = wait_for(
                lambda: client.get(detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"] and not state["retryable"]
            with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
                rows = _attempts(db, "battle:" + run)
                by_node = {}
                for row in rows:
                    by_node.setdefault(row[0], []).append(row)
                assert [(r[1], r[3]) for r in by_node["scenario_pre_deduction"]] == [("questions", True)]
                assert sorted(r[1] for r in by_node["scenario_jev_decision"]) == ["primary", "primary_retry"]
                assert [r[1] for r in by_node["scenario_liquid_decision"]] == ["challenger"]
                assert len(by_node["scenario_decision_fallback"]) == 1
                assert by_node["scenario_decision_fallback"][0][1] == "fallback:q1"
                assert by_node["scenario_decision_fallback"][0][3]
                adjudication = db.execute(
                    "SELECT adjudication_json FROM scenario_challenge_runs WHERE id=%s", (run,)
                ).fetchone()[0]
                assert adjudication["source"] == "fallback_llm"
                assert adjudication["results"][0]["resolved_by"] == "fallback_llm"

            ai_service.fail_lanes.add("DecisionFallback")
            failed = _start_run(client, path, player, actor)
            failed_detail = f"/api/scenario-challenges/{failed}"
            state = wait_for(
                lambda: client.get(failed_detail, headers=player).json(),
                lambda view: view["status"] == "failed",
            )
            assert state["retryable"] and state["failed_lanes"] == []
            history = client.get(f"/api/scenarios/{scenario['slug']}/rosters/{roster['id']}", headers=player).json()
            row = next(item for item in history["my_challenges"] if item["id"] == failed)
            assert row["retryable"]
            before = dict(ai_service.counts)
            ai_service.fail_lanes.discard("DecisionFallback")
            retry = client.post(failed_detail + "/retry", headers=player)
            assert retry.status_code == 202, retry.text
            state = wait_for(
                lambda: client.get(failed_detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"] and not state["retryable"]
            assert ai_service.counts["PreDeductionQuestionSet"] == before["PreDeductionQuestionSet"]
            assert ai_service.counts["decision"] == before["decision"]
            assert ai_service.counts["DecisionFallback"] > before["DecisionFallback"]
            history = client.get(f"/api/scenarios/{scenario['slug']}/rosters/{roster['id']}", headers=player).json()
            row = next(item for item in history["my_challenges"] if item["id"] == failed)
            assert not row["retryable"]
        finally:
            ai_service.decisions = previous
            ai_service.fail_lanes.clear()


def test_narration_all_failed_and_partial_lane_retry(ai_service):
    with TestClient(app) as client:
        scenario, _, player, roster, actor = _battle_fixture(client, "nr")
        path = f"/api/scenario-rosters/{roster['id']}/challenges"
        try:
            ai_service.fail_lanes.update({"global", "challenger", "guardian"})
            failed = _start_run(client, path, player, actor)
            detail = f"/api/scenario-challenges/{failed}"
            state = wait_for(
                lambda: client.get(detail, headers=player).json(),
                lambda view: view["status"] == "failed",
            )
            assert state["retryable"]
            assert set(state["failed_lanes"]) == {"global", "challenger", "guardian"}
            history = client.get(f"/api/scenarios/{scenario['slug']}/rosters/{roster['id']}", headers=player).json()
            assert next(item for item in history["my_challenges"] if item["id"] == failed)["retryable"]
            before = dict(ai_service.counts)
            ai_service.fail_lanes.clear()
            assert client.post(detail + "/retry", headers=player).status_code == 202
            state = wait_for(
                lambda: client.get(detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"] and not state["retryable"] and state["failed_lanes"] == []
            assert state["messages"][-1]["challenger_text"]
            assert ai_service.counts["PreDeductionQuestionSet"] == before["PreDeductionQuestionSet"]
            assert ai_service.counts["BattleSkeleton"] == before["BattleSkeleton"]
            with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
                messages = db.execute(
                    "SELECT messages FROM scenario_challenge_runs WHERE id=%s", (failed,)
                ).fetchone()[0]
                stored = messages[-1]
                assert stored["challenger_text"] and stored["guardian_text"] and stored["omniscient"]
                retry_job = db.execute(
                    "SELECT id FROM llm_gateway.jobs WHERE target=%s AND id LIKE 'retry:%%' ORDER BY created_at DESC LIMIT 1",
                    (failed,),
                ).fetchone()[0]
                nodes = {row[0] for row in _attempts(db, retry_job)}
                assert nodes == {
                    "scenario_narration_global",
                    "scenario_narration_challenger",
                    "scenario_narration_guardian",
                }

            ai_service.fail_lanes.add("challenger")
            partial = _start_run(client, path, player, actor)
            partial_detail = f"/api/scenario-challenges/{partial}"
            state = wait_for(
                lambda: client.get(partial_detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"]
            assert state["narration_status"]["challenger"] == "unavailable"
            assert "challenger" in state["failed_lanes"]
            assert state["retryable"]
            before = dict(ai_service.counts)
            ai_service.fail_lanes.clear()
            assert client.post(partial_detail + "/retry", headers=player).status_code == 202
            state = wait_for(
                lambda: client.get(partial_detail, headers=player).json(),
                lambda view: view["narration_status"].get("challenger") == "ready",
            )
            assert state["status"] == "won" and not state["retryable"]
            assert state["messages"][-1]["challenger_text"]
            assert ai_service.counts["challenger"] > before["challenger"]
            assert ai_service.counts["global"] == before["global"]
            assert ai_service.counts["guardian"] == before["guardian"]
        finally:
            ai_service.fail_lanes.clear()


def test_business_content_retry_and_direct_failure_are_distinct(ai_service):
    with TestClient(app) as client:
        _, _, player, roster, actor = _battle_fixture(client, "cr")
        path = f"/api/scenario-rosters/{roster['id']}/challenges"
        try:
            before = dict(ai_service.counts)
            ai_service.invalid_once.add("PreDeductionQuestionSet")
            run = _start_run(client, path, player, actor)
            detail = f"/api/scenario-challenges/{run}"
            state = wait_for(
                lambda: client.get(detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"]
            assert ai_service.counts["PreDeductionQuestionSet"] - before["PreDeductionQuestionSet"] == 2
            with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
                rows = [r for r in _attempts(db, "battle:" + run) if r[0] == "scenario_pre_deduction"]
                assert [(r[1], r[2], r[3], r[4]) for r in rows] == [
                    ("questions", 0, False, "succeeded"),
                    ("questions", 1, True, "succeeded"),
                ]

            before = dict(ai_service.counts)
            ai_service.fail_lanes.add("PreDeductionQuestionSet")
            failed = _start_run(client, path, player, actor)
            failed_detail = f"/api/scenario-challenges/{failed}"
            state = wait_for(
                lambda: client.get(failed_detail, headers=player).json(),
                lambda view: view["status"] == "failed",
            )
            assert state["retryable"]
            assert ai_service.counts["PreDeductionQuestionSet"] - before["PreDeductionQuestionSet"] == 3
            with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:
                rows = [r for r in _attempts(db, "battle:" + failed) if r[0] == "scenario_pre_deduction"]
                assert len(rows) == 1 and rows[0][4] == "failed"
            ai_service.fail_lanes.clear()
            assert client.post(failed_detail + "/retry", headers=player).status_code == 202
            state = wait_for(
                lambda: client.get(failed_detail, headers=player).json(),
                lambda view: view["status"] in {"won", "lost"},
            )
            assert state["won"] and ai_service.counts["PreDeductionQuestionSet"] > before["PreDeductionQuestionSet"]
        finally:
            ai_service.fail_lanes.clear()
            ai_service.invalid_once.clear()
