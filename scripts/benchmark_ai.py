"""Benchmark the current checkout against the loopback simulator.

Run from the repository root with python -m scripts.benchmark_ai. The selected
checkout needs its Python dependencies and a Go toolchain. A new isolated local
database is created per run. No real provider credentials are used.
"""

import argparse
import asyncio
import json
import math
import secrets
import subprocess
import sys
import tempfile
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
import psycopg

from tests.ai_runtime import environment, free_port, process, simulator


def pct(xs):
    values = sorted(xs)
    return (
        {
            f"p{p}_ms": round(values[math.ceil(len(xs) * p / 100) - 1] * 1000, 1)
            for p in (50, 95, 99)
        }
        if xs
        else {}
    )


def seed(platform, ai, db, count):
    actors = []
    with httpx.Client(trust_env=False, timeout=20) as http:
        for i in range(count):
            name = "bench" + uuid4().hex[:8]
            data = {
                "username": name,

                "password": secrets.token_hex(12),
            }
            http.post(platform + "/api/auth/register", json=data).raise_for_status()
            token = (
                http.post(platform + "/api/auth/login", json=data)
                .raise_for_status()
                .json()["access_token"]
            )
            http.headers["Authorization"] = "Bearer " + token
            http.post(ai + "/api/llm/credits/check-in").raise_for_status()
            if i == 0:
                db.execute("UPDATE users SET role='admin' WHERE username=%s", (name,))
                scene = (
                    http.post(
                        platform + "/api/admin/scenarios",
                        json={
                            "name": "压测卷",
                            "subtitle": "观察",
                            "introduction": "推演",
                            "background": "起点",
                            "victory_condition": "抵达终点",
                            "rules": ["不可越界"],
                            "judgement_rules": ["超时失败"],
                        },
                    )
                    .raise_for_status()
                    .json()["id"]
                )
                http.post(f"{platform}/api/admin/scenarios/{scene}/publish").raise_for_status()
            art = (
                http.post(
                    platform + "/api/creator/abilities", json={"name": "观察", "effect": "发现线索"}
                )
                .raise_for_status()
                .json()["id"]
            )
            character = (
                http.post(
                    platform + "/api/creator/characters", json={"name": "行者", "bio": "追踪"}
                )
                .raise_for_status()
                .json()["id"]
            )
            http.put(
                f"{platform}/api/creator/characters/{character}",
                json={"name": "行者", "bio": "追踪", "ability_ids": [art]},
            ).raise_for_status()
            if i == 0:
                roster = (
                    http.post(
                        f"{platform}/api/creator/scenarios/{scene}/rosters",
                        json={"character_id": character, "guidance": "观察"},
                    )
                    .raise_for_status()
                    .json()["id"]
                )
            actors.append((character, {"Authorization": "Bearer " + token}))
    return actors, roster


def server_processes(processes):
    import psutil

    # Windows virtual environments may start a Python launcher before the interpreter.
    stats = [psutil.Process(p.pid) for p in processes]
    return [(p.children(recursive=True) or [p])[-1] for p in stats]


async def measure(args, ai, platform, actors, roster, processes):
    latency = {k: [] for k in ("submit", "first_text", "done", "platform")}
    successes, errors = Counter(), Counter()
    stats = server_processes(processes)
    rss = [0] * len(stats)

    def cpus():
        return [sum(p.cpu_times()[:2]) for p in stats]

    before = cpus()
    stop = asyncio.Event()
    async with httpx.AsyncClient(
        timeout=90, trust_env=False, limits=httpx.Limits(max_connections=2 * args.concurrency + 4)
    ) as client:

        async def observe():
            while not stop.is_set():
                for i, p in enumerate(stats):
                    rss[i] = max(rss[i], p.memory_info().rss)
                start = time.perf_counter()
                try:
                    (await client.get(platform + "/api/scenarios")).raise_for_status()
                    latency["platform"].append(time.perf_counter() - start)
                except httpx.HTTPError:
                    errors["browse"] += 1
                await asyncio.sleep(0.05)

        async def run(i):
            who = i % len(actors)
            character, headers = actors[who]
            key = str(uuid4())
            begin = time.perf_counter()
            try:
                result = await client.post(
                    f"{ai}/api/scenario-rosters/{roster}/challenges",
                    headers=headers,
                    json={"character_id": character, "strategy": "先观察", "request_id": key},
                )
                result.raise_for_status()
                latency["submit"].append(time.perf_counter() - begin)
                first = False
                async with client.stream(
                    "GET", f"{ai}/api/scenario-challenges/{key}/stream", headers=headers
                ) as stream:
                    stream.raise_for_status()
                    async for line in stream.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        e = json.loads(line[5:])
                        if not first and (
                            e.get("text") or e.get("turn", {}).get("challenger_text")
                        ):
                            latency["first_text"].append(time.perf_counter() - begin)
                            first = True
                        if e.get("type") == "done":
                            latency["done"].append(time.perf_counter() - begin)
                            successes[who] += 1
                            return
                        if e.get("type") == "error":
                            errors["workflow"] += 1
                            return
                    errors["incomplete"] += 1
            except httpx.HTTPError as exc:
                errors[
                    str(exc.response.status_code)
                    if isinstance(exc, httpx.HTTPStatusError)
                    else type(exc).__name__
                ] += 1

        async def worker(n):
            for i in range(n, args.runs, args.concurrency):
                await run(i)

        start = time.perf_counter()
        poll = asyncio.create_task(observe())
        await asyncio.gather(*(worker(i) for i in range(args.concurrency)))
        elapsed = time.perf_counter() - start
        stop.set()
        await poll
    return dict(
        runs=args.runs,
        seconds=round(elapsed, 3),
        success=len(latency["done"]),
        texts=len(latency["first_text"]),
        browse_samples=len(latency["platform"]),
        errors=errors,
        per_user=[successes[i] for i in range(len(actors))],
        throughput=round(len(latency["done"]) / elapsed, 3),
        cpu_seconds=[round(x - y, 2) for x, y in zip(cpus(), before)],
        peak_rss_mib=[round(x / 2**20, 1) for x in rss],
        **{k: pct(v) for k, v in latency.items()},
    )


def platform_command(port, profile):
    if not profile:
        return [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--no-access-log",
        ]
    # Start after seeding. Profile the same event-loop thread as the HTTP handlers.
    return [
        sys.executable,
        "-c",
        """
import cProfile
import sys
from pathlib import Path
import uvicorn
output = Path(sys.argv[2]) if sys.argv[2] else None
profiler = cProfile.Profile()
class Server(uvicorn.Server):
    enabled = False
    async def on_tick(self, counter):
        if output and not self.enabled and output.with_suffix('.start').exists():
            self.enabled = True
            profiler.enable()
        if self.enabled and output.with_suffix('.stop').exists():
            profiler.disable()
            profiler.dump_stats(str(output))
            return True
        return await super().on_tick(counter)
Server(uvicorn.Config("app.main:app", host="127.0.0.1", port=int(sys.argv[1]), access_log=False)).run()
""",
        str(port),
        str(profile or ""),
    ]


@contextmanager
def stack(args, fake, root, users, redis_db):
    name = "ynfight_bench_" + uuid4().hex[:10]
    prefix = f"postgresql://ynfight:ynfight@127.0.0.1:{args.pg_port}/"
    with psycopg.connect(prefix + "postgres", autocommit=True) as db:
        db.execute("CREATE DATABASE " + name)
    with (
        tempfile.TemporaryDirectory() as tmp,
        psycopg.connect(prefix + name, autocommit=True) as db,
    ):
        db_url = prefix.replace("postgresql:", "postgresql+asyncpg:") + name
        env = environment(
            fake, db_url, f"redis://127.0.0.1:{args.redis_port}/{redis_db}", secrets.token_hex(32)
        )
        if getattr(args, "inflight", None) is not None:
            env["LLM_GLOBAL_INFLIGHT"] = str(args.inflight)
        env.pop("PYTHONPATH", None)
        env.update(
            RATELIMIT_REGISTER="10000/minute",
            RATELIMIT_LOGIN="10000/minute",
            DB_POOL_ENABLED="true",
            DB_POOL_SIZE="20",
        )
        port = free_port()
        profile = Path(tmp, "platform.prof") if args.profile_python else None
        env["LLM_GATEWAY_URL"] = "http://" + env["LLM_GATEWAY_LISTEN"]
        platform = f"http://127.0.0.1:{port}"
        ai = "http://" + env["AI_PUBLIC_LISTEN"]
        binary = str(Path(tmp) / "gateway.exe")
        subprocess.run(
            ["go", "build", "-o", binary, "."], cwd=root / "gateway", env=env, check=True
        )
        subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"], cwd=root, env=env, check=True
        )
        with (
            process([binary], env, env["LLM_GATEWAY_URL"] + "/health", root) as gateway,
            process(
                platform_command(port, profile),
                env,
                platform + "/api/health",
                root,
            ) as py,
        ):
            actors, roster = seed(platform, ai, db, users)
            time.sleep(1)
            fake.counts.clear()
            yield SimpleNamespace(
                name=name,
                db=db,
                tmp=tmp,
                env=env,
                binary=binary,
                ai=ai,
                platform=platform,
                actors=actors,
                roster=roster,
                processes=[py, gateway],
                profile=profile,
            )


def counts(db):
    return db.execute("""
        SELECT
          (SELECT count(*) FROM scenario_challenge_runs
           WHERE status='won' AND won AND messages->-1->>'challenger_text'='challenger-end'
             AND messages->-1->>'guardian_text'='guardian-end'
             AND messages->-1->>'omniscient'='global-end'),
          (SELECT count(*) FROM llm_gateway.actions
           WHERE id LIKE 'battle:%' AND finished AND held=0 AND points=1),
          (SELECT count(*) FROM llm_gateway.jobs WHERE kind='battle' AND state IN ('ready','running'))
    """).fetchone()


def batch(service, fake, runs, concurrency, delay, users):
    fake.delay = delay
    with fake.lock:
        fake.counts.clear()
    deadline = time.monotonic() + 25
    while True:
        views, paid, pending = counts(service.db)
        if not pending:
            break
        if time.monotonic() >= deadline:
            raise RuntimeError("Previous settlements still pending")
        time.sleep(0.1)
    processes = server_processes(service.processes)
    before = [sum(p.cpu_times()[:2]) for p in processes]
    report = asyncio.run(
        measure(
            SimpleNamespace(runs=runs, concurrency=concurrency),
            service.ai,
            service.platform,
            service.actors[:users],
            service.roster,
            service.processes,
        )
    )
    start = time.perf_counter()
    while True:
        complete, finished, pending = counts(service.db)
        if not pending and finished - paid == runs:
            break
        if time.perf_counter() - start > 25:
            break
        time.sleep(0.1)
    report.update(
        delay=delay,
        concurrency=concurrency,
        calls=dict(fake.counts),
        complete_views=complete - views,
        paid=finished - paid,
        pending=pending,
        settlement_wait=round(time.perf_counter() - start, 3),
        total_cpu_seconds=[round(sum(p.cpu_times()[:2]) - b, 3) for p, b in zip(processes, before)],
    )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--profile-python", type=Path, help="write an optional cProfile of the platform thread"
    )
    parser.add_argument("--pg-port", type=int, default=5432)
    parser.add_argument("--redis-port", type=int, default=6380)
    parser.add_argument("--users", type=int, default=4)
    parser.add_argument("--runs", type=int, default=24)
    parser.add_argument("--concurrency", type=int, default=8)
    parser.add_argument("--delay", type=float, default=0.15)
    parser.add_argument(
        "--serve",
        action="store_true",
        help="leave a local test stack on ephemeral ports for browser verification",
    )
    args = parser.parse_args()
    with simulator() as fake:
        fake.delay = args.delay
        with stack(args, fake, Path.cwd(), args.users, 12) as service:
            profile, tmp, name = service.profile, service.tmp, service.name
            platform, ai, roster = service.platform, service.ai, service.roster
            py, gateway = service.processes
            actors = service.actors
            if args.serve:
                print("ready", name, roster, tmp, platform, ai, flush=True)
                while not Path(tmp, "stop").exists():
                    time.sleep(1)
                return
            if profile:
                profile.with_suffix(".start").touch()
                time.sleep(0.25)
                report = asyncio.run(measure(args, ai, platform, actors, roster, [py, gateway]))
                profile.with_suffix(".stop").touch()
                py.wait(timeout=15)
                args.profile_python.write_bytes(profile.read_bytes())
                report.update(
                    calls=fake.counts,
                    delay=args.delay,
                    concurrency=args.concurrency,
                )
            else:
                report = batch(service, fake, args.runs, args.concurrency, args.delay, args.users)
            report.update(database=name)
            print(json.dumps(report), flush=True)


if __name__ == "__main__":
    main()
