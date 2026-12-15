"""跨进程任务接管、共享额度、结算和 SSE 验收，使用隔离库和模拟上游。"""

import argparse
import json
import time
from pathlib import Path
from uuid import uuid4

import httpx

from scripts.benchmark_ai import stack
from tests.ai_runtime import free_port, process, simulator, wait_for


def verify_shared_budget(first, client, second, character, fake):
    budget = int(first.env["LLM_DAILY_TOKEN_BUDGET"])
    first.db.execute(
        """INSERT INTO llm_gateway.budgets (day, bucket, consumed)
           VALUES ((now() AT TIME ZONE 'Asia/Shanghai')::date, 'platform_tokens:0', %s)
           ON CONFLICT (day, bucket) DO UPDATE SET consumed=EXCLUDED.consumed""",
        (budget,),
    )
    calls = fake.counts.copy()
    credits = client.get(f"{first.ai}/api/llm/credits").raise_for_status().json()
    for address in (first.ai, second):
        request = str(uuid4())
        client.post(
            f"{address}/api/scenario-rosters/{first.roster}/challenges",
            json={"character_id": character, "strategy": "先观察", "request_id": request},
        ).raise_for_status()
        job = "battle:" + request
        failure = wait_for(
            lambda job=job: first.db.execute(
                "SELECT state, last_error FROM llm_gateway.jobs WHERE id=%s", (job,)
            ).fetchone(),
            lambda state: state is not None and state[0] in ("done", "failed"),
        )
        assert failure == ("failed", "budget_exhausted"), failure
        balance = client.get(f"{address}/api/llm/credits").raise_for_status().json()
        assert (balance["points"], balance["available"]) == (credits["points"], credits["available"])
    assert fake.counts == calls


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-port", type=int, default=5432)
    parser.add_argument("--redis-port", type=int, default=6380)
    parser.add_argument("--kill-during-provider", action="store_true")
    args = parser.parse_args()
    args.profile_python = None
    # The original instance occupies its only worker until the provider is
    # released. It cannot reclaim the expired job before the second instance.
    args.inflight = 1

    with simulator() as fake, stack(args, fake, Path.cwd(), 2, 9) as first:
        character, player = first.actors[1]
        challenge = str(uuid4())
        path = f"/api/scenario-challenges/{challenge}"
        fake.delay = 1
        fake.pause_lane = "PreDeductionQuestionSet"
        with httpx.Client(timeout=20, trust_env=False, headers=player) as client:
            client.post(
                f"{first.ai}/api/scenario-rosters/{first.roster}/challenges",
                json={"character_id": character, "strategy": "先观察", "request_id": challenge},
            ).raise_for_status()
            # Start the second process only after the first has claimed the workflow.
            wait_for(lambda: fake.counts["PreDeductionQuestionSet"], lambda n: n == 1)
            if args.kill_during_provider:
                first.processes[1].kill()
                first.processes[1].wait(timeout=5)
                first.db.execute(
                    "UPDATE llm_gateway.attempts SET recovery_at=now() WHERE action_id=%s",
                    ("battle:" + challenge,),
                )
            internal = f"127.0.0.1:{free_port()}"
            public = f"127.0.0.1:{free_port()}"
            env = dict(first.env, LLM_GATEWAY_LISTEN=internal, AI_PUBLIC_LISTEN=public)
            with process([first.binary], env, f"http://{internal}/health"):
                first.db.execute(
                    "UPDATE llm_gateway.jobs SET available_at=now() WHERE id=%s",
                    ("battle:" + challenge,),
                )
                wait_for(
                    lambda: first.db.execute(
                        "SELECT version FROM llm_gateway.jobs WHERE id=%s", ("battle:" + challenge,)
                    ).fetchone()[0],
                    lambda version: version == 2,
                )
                fake.resume.set()
                events = []
                deadline = time.monotonic() + 30
                with client.stream("GET", f"http://{public}{path}/stream") as stream:
                    stream.raise_for_status()
                    for line in stream.iter_lines():
                        if time.monotonic() > deadline:
                            raise TimeoutError(f"SSE did not finish: {events}")
                        if not line.startswith("data:"):
                            continue
                        event = json.loads(line[5:])
                        events.append(event["type"])
                        assert not event["type"].startswith("deduction_")
                        assert "guardian-end" not in line and "global-end" not in line
                        if event["type"] == "narration_chunk":
                            assert (
                                event["side"] == "challenger" and event["text"] == "challenger-end"
                            )
                        if event["type"] in ("done", "error"):
                            break
                assert "narration_chunk" in events and events[-1] == "done", events
                state = client.get(f"http://{public}{path}").raise_for_status().json()
                assert state["status"] == "won" and not state["god_unlocked"]
                assert fake.counts["PreDeductionQuestionSet"] == 1
                assert sum(fake.counts.values()) == (5 if args.kill_during_provider else 6)
                assert first.db.execute(
                    "SELECT finished, held, points FROM llm_gateway.actions WHERE id=%s",
                    ("battle:" + challenge,),
                ).fetchone() == (True, 0, 1)
                shared_budget = not args.kill_during_provider
                if shared_budget:
                    verify_shared_budget(first, client, f"http://{public}", character, fake)
                print(json.dumps({
                    "events": events, "calls": fake.counts, "database": first.name,
                    "shared_budget_rejections": 2 if shared_budget else 0,
                }))


if __name__ == "__main__":
    main()
