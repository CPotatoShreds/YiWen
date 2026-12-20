"""Ability understanding job metadata."""

from __future__ import annotations

from meta_common import info_lines, llm_node, plain_node
from samples import ABILITY_DETAIL, ABILITY_EFFECT, ABILITY_NAME

NODES = [
    plain_node(
        nid="src_ability",
        kind="source",
        label="奇术正文",
        sub="abilities · revision",
        kicker="理解 · 输入",
        summary="异闻师创建或修改奇术时，Python 在同一事务里登记带 revision 的 ability job，Go 领取并执行。",
        x=996,
        y=760,
        w=136,
        h=80,
        group="g_ability",
        info={
            "lines": info_lines(
                ("入队", "app/services/ai_jobs.py 随奇术写入同事务提交 understanding 任务"),
                ("读取", "Go 按 ability id + owner + revision 读取 name、effect、detail"),
                ("并发", "同一奇术修改会递增 revision；旧 revision 结果不得覆盖新内容"),
            ),
            "code": "s.understand(ctx, j)  // gateway/jobs.go:260",
        },
    ),
    llm_node(
        nid="understanding",
        label="三相槽位解析",
        kicker="奇术理解 · 01",
        summary="把异闻师写下的奇术「效果」与「详细解释」忠实解析成契相 / 显相 / 果相的结构化槽位，供后续推演作为奇术面板依据。",
        x=1158,
        y=750,
        w=204,
        h=100,
        group="g_ability",
        inputs={
            "name": {
                "origin": "abilities.name",
                "builder": "SQL 读取 name",
                "ref": "gateway/jobs.go:271-292",
                "format": "原样传入。",
                "sample": ABILITY_NAME,
            },
            "effect": {
                "origin": "abilities.effect（奇术效果）",
                "builder": "SQL 读取 effect",
                "ref": "gateway/jobs.go:271-292",
                "format": "原样传入；提示词要求只解析槽位，不改写原文。",
                "sample": ABILITY_EFFECT,
            },
            "detail": {
                "origin": "abilities.detail（详细解释，可为空串）",
                "builder": "SQL 读取 detail",
                "ref": "gateway/jobs.go:271-292",
                "format": "原样传入；为空时占位符替换成空字符串（仍保留【详细解释】标题）。",
                "sample": ABILITY_DETAIL,
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → AbilitySlot",
            "validate": "verdict.zero_phase、verdict.source_phases、verdict.summary，以及 pre / mid / post 的 present 均必须存在（Go 判空）；缺任一即内容重试。",
            "normalize": "整个 AbilitySlot 序列化为 JSON 写回 abilities.understanding；revision 不匹配则结果作废。",
            "consumers": [
                {"node": "src_battle", "how": "后续对局快照携带奇术槽位，作为推演与裁定的事实依据"},
                {"node": "scenario_battle_skeleton", "how": "通过 battleContext 的奇术面板进入战场信息"},
            ],
            "failure": "失败标记 job failed，不覆盖旧 understanding；重新保存奇术可再次触发。",
        },
        schedule=[
            ("触发", "奇术创建 / 修改时，Python 同事务登记 ability job"),
            ("并发", "按任务队列调度，独立于对局"),
            ("校验", "仅校验必需字段非空，不校验语义"),
            ("落库", "abilities.understanding + updated_at；检查 understanding_revision 一致"),
        ],
        prompt_note="模板里的 JSON 示例花括号（如 {\"name\": …}）不匹配 Go 的占位符正则 {[a-z_]+}，不会被替换；只有 name / effect / detail 三个占位符生效。系统提示词是手调内容，修改前请确认影响范围。",
    ),
]
