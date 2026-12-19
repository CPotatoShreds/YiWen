"""Loopback-only provider simulator shared by API tests and the benchmark."""

import base64
import json
import os
import secrets
import socket
import subprocess
import threading
import time
from collections import Counter
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
from fastapi.testclient import TestClient


class Simulator(ThreadingHTTPServer):
    request_queue_size = 512
    outcome = "achieved"
    delay = 0.02
    fail_lane = None
    decisions = True

    def __init__(self, *args):
        super().__init__(*args)
        self.counts = Counter()
        self.lock = threading.Lock()
        self.fail_lanes = set()
        self.invalid_once = set()
        self.pause_lane = None
        self.resume = threading.Event()


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = body["model"]
        name = "decision" if "questions" in body else "stream"
        if body.get("tools"):
            name = body["tools"][0]["function"]["name"]
        elif body.get("stream"):
            messages = json.dumps(body["messages"], ensure_ascii=False)
            name = next(
                (
                    lane
                    for lane in ["global", "challenger", "guardian"]
                    if f"fixture-{lane}" in messages
                ),
                "stream",
            )
        with self.server.lock:
            self.server.counts[name] += 1
            fail = name in self.server.fail_lanes or self.server.fail_lane == name
            if self.server.fail_lane == name:
                self.server.fail_lane = None
            invalid = name in self.server.invalid_once
            if invalid:
                self.server.invalid_once.discard(name)
        if self.server.pause_lane == name:
            self.server.resume.wait(10)
        time.sleep(self.server.delay)
        if fail:
            self.send_error(429)
            return
        self.send_response(200)
        self.send_header(
            "Content-Type", "text/event-stream" if body.get("stream") else "application/json"
        )
        self.end_headers()
        reply = {
            "id": "sim",
            "model": model,
            "created": 123456,
            "object": "chat.completion",
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
        }
        if name == "decision":
            reply["answers"] = (
                {
                    k: {"type": "choice", "choice": "o1", "probabilities": {"o1": 0.9, "o2": 0.1}}
                    for k in body["questions"]
                }
                if self.server.decisions
                else {}
            )
        elif invalid and body.get("tools"):
            reply["choices"] = [
                {
                    "index": 0,
                    "finish_reason": "tool_calls",
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": "bad",
                                "type": "function",
                                "function": {"name": name, "arguments": "{"},
                            }
                        ],
                    },
                }
            ]
        elif body.get("stream"):
            reply["object"] = "chat.completion.chunk"
            for text, stop in [(name, None), ("-end", "stop")]:
                reply["choices"] = [{"index": 0, "delta": {"content": text}, "finish_reason": stop}]
                self.wfile.write(f"data: {json.dumps(reply)}\n\n".encode())
                self.wfile.flush()
                time.sleep(self.server.delay)
            self.wfile.write(b"data: [DONE]\n\n")
            return
        else:
            results = {
                "PreDeductionQuestionSet": {
                    "questions": [
                        {
                            "instructions": "谁先",
                            "options": ["先", "后"],
                        }
                    ]
                },
                "DecisionFallback": {"choice": "o1"},
                "BattleSkeleton": {
                    "outcome": self.server.outcome,
                    "reason": "依据卷面判定",
                    "outline": ["fixture-global", "中", "终"],
                    "challenger_outline": ["fixture-challenger", "中", "终"],
                    "guardian_outline": ["fixture-guardian", "中", "终"],
                },
                "AbilitySlot": {
                    "verdict": {"zero_phase": True, "source_phases": [], "summary": "测试槽位"},
                    "pre": {"present": False},
                    "mid": {"present": False},
                    "post": {"present": False},
                },
                "PairMatch": {"text": "观察", "verdict": "是", "reason": "隐藏分析"},
                "Verification": {"cracked": True, "missing": ""},
            }
            tool = {
                "id": "test",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(results[name])},
            }
            reply["choices"] = [
                {
                    "index": 0,
                    "finish_reason": "tool_calls",
                    "message": {"role": "assistant", "content": None, "tool_calls": [tool]},
                }
            ]
        self.wfile.write(json.dumps(reply).encode())


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextmanager
def simulator():
    with Simulator(("127.0.0.1", 0), Provider) as provider:
        thread = threading.Thread(target=provider.serve_forever, daemon=True)
        thread.start()
        try:
            yield provider
        finally:
            provider.shutdown()
            thread.join()


def environment(provider, db, redis, key):
    host = f"http://127.0.0.1:{provider.server_port}"
    models = ["mock", "jev", "liquid"]
    return dict(
        os.environ,
        DEBUG="true",
        SECRET_KEY=key,
        AUTH_COOKIE_SECURE="false",
        DATABASE_URL=db,
        LLM_GATEWAY_DATABASE_URL=db.replace("+asyncpg", ""),
        REDIS_URL=redis,
        LLM_LIMIT_REDIS_URL=redis,
        LLM_GATEWAY_TOKEN=secrets.token_hex(24),
        LLM_GATEWAY_STORAGE_KEY=base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
        LLM_GATEWAY_LISTEN=f"127.0.0.1:{free_port()}",
        AI_PUBLIC_LISTEN=f"127.0.0.1:{free_port()}",
        LLM_BASE_URL=host + "/v1",
        LLM_API_KEY="local-simulator",
        LLM_MODEL=models[0],
        DECISION_API_URL=host + "/decisions",
        DECISION_API_KEY="local-simulator",
        DECISION_MODEL_PRIMARY=models[1],
        DECISION_MODEL_CHALLENGER=models[2],
        LLM_MODEL_MULTIPLIERS=json.dumps(dict(zip(models, (1, 0, 0)))),
        LLM_DAILY_TOKEN_BUDGET="1000000000",
        RATELIMIT_CHALLENGE="100000/minute",
        LLM_USER_RPM="100000",
        LLM_GLOBAL_RPM="100000",
        LLM_ACCOUNT_RPM="100000",
        LLM_ACCOUNT_TPM="1000000000",
        LLM_GLOBAL_INFLIGHT="128",
        LLM_USER_INFLIGHT="8",
    )


@contextmanager
def process(command, env, health, cwd=None):
    with subprocess.Popen(command, env=env, cwd=cwd) as proc:
        try:
            with httpx.Client(trust_env=False, timeout=2) as http:
                for _ in range(160):
                    if proc.poll() is not None:
                        raise RuntimeError(f"Service stopped with exit code {proc.returncode}")
                    try:
                        if http.get(health).status_code == 200:
                            break
                    except httpx.TransportError:
                        pass
                    time.sleep(0.1)
                else:
                    raise TimeoutError(health)
            yield proc
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


class AIClient(TestClient):
    """Same-origin test ingress. Python handles platform paths, Go handles AI paths."""

    address = ""

    def send(self, request, **kwargs):
        path = request.url.path
        if path.startswith(
            (
                "/api/levels",
                "/api/admin/levels",
                "/api/llm",
                "/api/scenario-challenges/",
            )
        ) or (path.startswith("/api/scenario-rosters/") and path.endswith("/challenges")):
            assert self.address
            with httpx.Client(
                base_url=self.address, trust_env=False, timeout=20, verify=False
            ) as client:
                headers = dict(request.headers)
                headers.pop("host", None)
                response = client.request(
                    request.method,
                    request.url.raw_path.decode(),
                    headers=headers,
                    content=request.content,
                )
                # Cookies belong to the original browser origin.
                response.request = request
                self.cookies.extract_cookies(response)
                return response
        return super().send(request, **kwargs)


def wait_for(get, ready, timeout=8):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = get()
        if ready(value):
            return value
        time.sleep(0.05)
    raise AssertionError(f"timeout, last response {value!r}")
