"""Shared helpers and chain groups for the workbench metadata."""

from __future__ import annotations

GROUPS = [
    {
        "id": "g_battle",
        "x": 20,
        "y": 20,
        "w": 1360,
        "h": 620,
        "title": "对局推演",
        "sub": "battle job",
        "caption": "gateway/battle.go::battle() · 预推演 → 裁定链 → 骨架 → 三路转写",
        "foot": "三路转写并行；单路失败只把该视角标 unavailable，不自动补写；三路全败整局 failed。",
    },
    {
        "id": "g_guess",
        "x": 20,
        "y": 660,
        "w": 930,
        "h": 500,
        "title": "猜词检定",
        "sub": "guess / verify job",
        "caption": "gateway/guess.go::applyGuess() · 原子 × 待定奇术并发，最多 4 个 worker，逐项提交",
        "foot": "整轮猜测失败保留失败记录并退还一次次数；检定全部看破后解锁全局推演正文。",
        "lanes": [
            {"text": "① 道出猜测 · guess job", "x": 44, "y": 722},
            {"text": "② 核验看破 · verify job", "x": 44, "y": 924},
        ],
    },
    {
        "id": "g_ability",
        "x": 970,
        "y": 660,
        "w": 410,
        "h": 270,
        "title": "奇术理解",
        "sub": "ability job",
        "caption": "Python 创建 / 修改奇术后同事务入队，Go 执行",
        "foot": "输出 AbilitySlot 写回 abilities.understanding（JSON），后续对局快照把它作为奇术面板依据。",
    },
    {
        "id": "g_legend",
        "x": 970,
        "y": 950,
        "w": 410,
        "h": 210,
        "title": "图例与读法",
        "sub": "legend",
        "caption": "本页只展示链路，编排以 gateway 代码为准",
        "foot": None,
    },
]


def llm_node(
    *,
    nid: str,
    label: str,
    kicker: str,
    summary: str,
    x: int,
    y: int,
    w: int = 236,
    h: int = 100,
    group: str = "g_battle",
    inputs: dict | None = None,
    output: dict | None = None,
    schedule: list | None = None,
    prompt_note: str = "",
) -> dict:
    return {
        "id": nid,
        "kind": "llm",
        "label": label,
        "kicker": kicker,
        "summary": summary,
        "group": group,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "inputs": inputs or {},
        "output": output or {},
        "schedule": schedule or [],
        "promptNote": prompt_note,
    }


def plain_node(
    *,
    nid: str,
    kind: str,
    label: str,
    sub: str,
    kicker: str,
    summary: str,
    x: int,
    y: int,
    w: int,
    h: int,
    group: str,
    info: dict,
) -> dict:
    return {
        "id": nid,
        "kind": kind,
        "label": label,
        "sub": sub,
        "kicker": kicker,
        "summary": summary,
        "group": group,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "info": info,
    }


def info_lines(*pairs: tuple[str, str]) -> list[dict]:
    return [{"k": k, "v": v} for k, v in pairs]
