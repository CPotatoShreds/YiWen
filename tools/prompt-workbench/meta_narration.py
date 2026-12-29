"""Narration lanes metadata (challenger, guardian, global) and delivery."""

from __future__ import annotations

from meta_common import info_lines, llm_node, plain_node
from samples import (
    ADJUDICATION,
    BATTLE_CONTEXT,
    INFO_CHALLENGER,
    INFO_GUARDIAN,
    OUTLINE_CHALLENGER,
    OUTLINE_GUARDIAN,
    SKELETON,
)

CHALLENGER_NAME = {
    "origin": "challenger_snapshot.character_name",
    "builder": 'str(p, "character_name")',
    "ref": "gateway/battle.go:614",
    "format": "原样传入。",
    "sample": "沈砚",
}
GUARDIAN_NAME = {
    "origin": "roster_snapshot.character_name",
    "builder": 'str(r, "character_name")',
    "ref": "gateway/battle.go:614",
    "format": "原样传入。",
    "sample": "顾青灯",
}
REPAIR = {
    "origin": "预留的修正说明",
    "builder": 'narrationArgs() 返回 "repair": ""',
    "ref": "gateway/battle.go:614",
    "format": "当前恒为空字符串（占位符替换后消失），用于将来追加返修要求。",
    "sample": "",
}
INFO_FORMAT = (
    "单行 JSON，键序固定（ordered() 对齐 Python 提示词的分隔符 `, ` 与 `: `，非 ASCII 不转义）：\n"
    "scenario：name、subtitle、introduction、background、victory_condition、rules[]、judgement_rules[]\n"
    "self：character_id（有则带）、character_name、character_bio、guidance（有则带）、abilities[{name, effect, detail}]\n"
    "opponent_public：character_name、character_bio"
)
OUTLINE_FORMAT = (
    "每条编号拼接为 `1. …` 换行；再把对手奇术名（≥2 字，按长度降序）全部替换为「对方的奇术」，最后 TrimSpace。"
)

NODES = [
    llm_node(
        nid="scenario_narration_challenger",
        label="挑战者正文",
        kicker="转写 · 并行",
        summary="以第三人称普通记叙写出挑战者奇人视角下的这场对决，只使用他能知道与亲历的事件和结果。",
        x=1128,
        y=72,
        w=212,
        inputs={
            "challenger_name": CHALLENGER_NAME,
            "guardian_name": GUARDIAN_NAME,
            "info": {
                "origin": "对局快照中挑战者可见的一方与公开信息",
                "builder": 'narrationArgs(side="challenger") · gateway/battle.go:582-615',
                "ref": "gateway/battle.go:599-614",
                "format": INFO_FORMAT,
                "sample": INFO_CHALLENGER,
            },
            "outline": {
                "origin": "战斗骨架的 challenger_outline 数组",
                "builder": "outline(b.Challenger) + 对手奇术名脱敏 · gateway/battle.go:582-614",
                "ref": "gateway/battle.go:604-613",
                "format": OUTLINE_FORMAT,
                "sample": OUTLINE_CHALLENGER,
            },
            "repair": REPAIR,
        },
        output={
            "parse": "纯文本输出（无 tool），SSE 流式累积。",
            "validate": "TrimSpace 后非空（empty narration）。",
            "normalize": "写入 views 消息 turn.challenger_text；挑战者与已解锁者可见。",
            "consumers": [
                {"node": "deliver_battle", "how": "随 views 回合落库，并由 SSE 推送"},
            ],
            "failure": "该路失败只标 views.challenger=unavailable，不自动补写；挑战者可在同局重试并复用骨架与其它成功视角。",
        },
        schedule=[
            ("触发", "battle job 在骨架落库后，与另外两路同时启动（wg.Go ×3）"),
            ("并发", "与 global、guardian 三路并行"),
            ("流式", "tool 为 null → Render 设置 stream=true"),
            ("落库", "成功文本写入 turns[].challenger_text"),
        ],
    ),
    llm_node(
        nid="scenario_narration_guardian",
        label="刻印正文",
        kicker="转写 · 并行",
        summary="以第三人称普通记叙写出刻印奇人视角下的这场对决，只写该视角下能知道与亲历的事件和结果。",
        x=1128,
        y=204,
        w=212,
        inputs={
            "guardian_name": GUARDIAN_NAME,
            "challenger_name": CHALLENGER_NAME,
            "info": {
                "origin": "对局快照中刻印一方可见的一侧与公开信息",
                "builder": 'narrationArgs(side="guardian") · gateway/battle.go:582-615',
                "ref": "gateway/battle.go:599-614",
                "format": INFO_FORMAT,
                "sample": INFO_GUARDIAN,
            },
            "outline": {
                "origin": "战斗骨架的 guardian_outline 数组",
                "builder": "outline(b.Guardian) + 对手奇术名脱敏 · gateway/battle.go:582-614",
                "ref": "gateway/battle.go:604-613",
                "format": OUTLINE_FORMAT,
                "sample": OUTLINE_GUARDIAN,
            },
            "repair": REPAIR,
        },
        output={
            "parse": "纯文本输出（无 tool），SSE 流式累积。",
            "validate": "TrimSpace 后非空（empty narration）。",
            "normalize": "写入 views 消息 turn.guardian_text；刻印一方与作者视图可见。",
            "consumers": [
                {"node": "deliver_battle", "how": "随 views 回合落库，并由 SSE 推送"},
            ],
            "failure": "该路失败只标 views.guardian=unavailable，不自动补写；挑战者可在同局重试并复用其余阶段。",
        },
        schedule=[
            ("触发", "battle job 在骨架落库后，与另外两路同时启动（wg.Go ×3）"),
            ("并发", "与 global、challenger 三路并行"),
            ("流式", "tool 为 null → Render 设置 stream=true"),
            ("落库", "成功文本写入 turns[].guardian_text"),
        ],
    ),
    llm_node(
        nid="scenario_narration_global",
        label="全局正文",
        kicker="转写 · 并行",
        summary="全知视角把骨架写成完整、确定的第三人称推演；推演全文只对已解锁的挑战者推送。",
        x=1128,
        y=336,
        w=212,
        inputs={
            "battle_context": {
                "origin": "当前对局快照",
                "builder": "battleContext(c) · gateway/battle.go:55",
                "ref": "gateway/battle.go:582-588",
                "format": "同预推演节点的七段纯文本。",
                "sample": BATTLE_CONTEXT,
            },
            "adjudication": {
                "origin": "裁定链完成后的 adjudicationState.Rendered",
                "builder": 'str(adj, "rendered")',
                "ref": "gateway/battle.go:236-255",
                "format": "同骨架节点的终审文本。",
                "sample": ADJUDICATION,
            },
            "skeleton": {
                "origin": "战斗骨架（outcome / reason / outline）",
                "builder": "narrationArgs(side=\"global\") · gateway/battle.go:582-588",
                "ref": "gateway/battle.go:583-588",
                "format": "固定四行结构：\n`结果：{挑战者达成 | 挑战者未达成}`（仅 outcome=achieved 写达成）\n`关键：{reason}`\n`主战斗大纲：`\n`1. {outline[0]}` 逐条编号换行",
                "sample": SKELETON,
            },
        },
        output={
            "parse": "纯文本输出（无 tool），SSE 流式增量 deduction_chunk；未解锁时不外推。",
            "validate": "TrimSpace 后非空（empty narration）。",
            "normalize": "写入 views 消息 turn.omniscient；仅当 c.unlocked=true 时推送与交付。",
            "consumers": [
                {"node": "deliver_battle", "how": "已解锁者可见；解锁由猜词全部看破或作者自打触发"},
            ],
            "failure": "该路失败标 views.global=unavailable；三路全败整局 failed；挑战者可同局重试。",
        },
        schedule=[
            ("触发", "battle job 骨架落库后，与另外两路同时启动"),
            ("并发", "三路并行（wg.Go ×3）"),
            ("推送条件", "c.unlocked=true 才推送；否则仍生成并落库"),
            ("流式", "SSE 事件 deduction_chunk 仅发给已解锁订阅者"),
        ],
    ),
    plain_node(
        nid="deliver_battle",
        kind="process",
        label="结算与交付",
        sub="views · SSE · 墨迹结算",
        kicker="对局 · 终局",
        summary="三路转写结果汇总成 views 回合：成功正文写入对应字段，失败视角记 unavailable；确定胜负并交付 SSE。",
        x=1128,
        y=512,
        w=212,
        h=68,
        group="g_battle",
        info={
            "lines": info_lines(
                ("写入", "views 消息：challenger_text / guardian_text / omniscient；derived.narration_status 记录每路 ready / unavailable"),
                ("判定", "achieved = (skeleton.outcome == \"achieved\")；胜负不重新解释"),
                ("交付", "SSE 按视角与解锁状态过滤；全局正文仅 unlocked=true 可见"),
                ("重试", "同局重试仅重跑 unavailable / retrying 的视角，复用已落库的裁定、骨架与成功视角"),
                ("结算", "至少一份正文对挑战者可见才结算墨迹。失败尝试不消耗墨迹"),
            ),
        },
    ),
]
