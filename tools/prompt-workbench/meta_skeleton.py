"""Battle chain metadata, part 2: fallback decision and battle skeleton."""

from __future__ import annotations

from meta_common import llm_node
from samples import ADJUDICATION, BATTLE_CONTEXT

NODES = [
    llm_node(
        nid="scenario_decision_fallback",
        label="兜底裁定",
        kicker="裁定链 · ④",
        summary="Jev 与 Liquid 都没能给出可用答案时，按题并发（≤3 个 worker）让 LLM 只凭题干与选项语义选一个最可能的 key。",
        x=532,
        y=452,
        inputs={
            "question": {
                "origin": "adjudication 中该题的 instructions（题目全文）",
                "builder": "q.Instructions · gateway/battle.go:415",
                "ref": "gateway/battle.go:384-470",
                "format": "原样传入，不加前缀。",
                "sample": "灯柄被削断后，顾青灯能否赤手挡下第二道月弧？",
            },
            "options": {
                "origin": "该题 options map（o1…oN）",
                "builder": "optionsText(q.Options) · gateway/battle.go:328",
                "ref": "gateway/battle.go:328-339",
                "format": "按 key 字典序排序，每行 `key：分支走向`，换行拼接。",
                "sample": "o1：不能挡下，月弧命中左肩，顾青灯失去行动能力\no2：能挡下，以青铜镜碎片反光遮断月光，月弧熄灭",
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → {choice}",
            "validate": "choice 必须存在于该题 options 的 key 集合；否则内容重试。",
            "normalize": "写回 Results[i].Decision=choice、Branch=options[choice]、Confidence=null、ResolvedBy=fallback_llm。",
            "consumers": [
                {"node": "scenario_battle_skeleton", "how": "经 adjudication.rendered 注入 {adjudication}"},
            ],
            "failure": "单题失败只记 nodeErr，其余题继续；题目最终仍未决时 rendered 增加【未决】段。",
        },
        schedule=[
            ("触发", "stage=fallback：Jev 两轮 + Liquid 之后仍未决的题"),
            ("并发", "按题并发，最多 3 个 worker；每题独立内容重试（默认 2 次总尝试）"),
            ("失败", "单题失败不阻塞其他题；fatal 错误终止整局"),
            ("step", "fallback:q1 等，按题 key 区分"),
        ],
    ),
    llm_node(
        nid="scenario_battle_skeleton",
        label="战斗骨架",
        kicker="对局 · 02",
        summary="不重新裁定，把终审分支整理成主战斗大纲与双方视角大纲，并判定挑战者是否达成胜利条件。",
        x=828,
        y=204,
        inputs={
            "battle_context": {
                "origin": "当前对局快照",
                "builder": "battleContext(c) · gateway/battle.go:55",
                "ref": "gateway/battle.go:793-795",
                "format": "同预推演节点的七段纯文本。",
                "sample": BATTLE_CONTEXT,
            },
            "adjudication": {
                "origin": "裁定链完成后的 adjudicationState.Rendered",
                "builder": "adjudicationState.complete() · gateway/battle.go:236",
                "ref": "gateway/battle.go:236-255",
                "format": "首行固定标题；每道已决题一行：\n`{序号}. {instructions} → {choice}：{branch}（置信 {0.00 | n/a}，{jev | liquid | fallback_llm}）`\n存在未决题时追加两行：`【未决】` 与 `- {instructions} → 推演不得将其作为胜负依据`。",
                "sample": ADJUDICATION,
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → skeleton 结构体",
            "validate": "outcome 只能是 achieved / failed；reason 非空；outline、challenger_outline、guardian_outline 各 3–6 条（skeleton.valid()）。",
            "normalize": "写入 scenario_challenge_runs.deduction_json；outcome=achieved 视为挑战者过关，其余均为未达成。",
            "consumers": [
                {"node": "scenario_narration_global", "how": "格式化为「结果：… / 关键：… / 主战斗大纲：1. …」注入 {skeleton}"},
                {"node": "scenario_narration_challenger", "how": "challenger_outline 编号拼接，并把对手奇术名替换为「对方的奇术」后注入 {outline}"},
                {"node": "scenario_narration_guardian", "how": "guardian_outline 编号拼接，并把对手奇术名替换为「对方的奇术」后注入 {outline}"},
            ],
            "failure": "解析或校验失败默认再试一次；再失败整局 failed。",
        },
        schedule=[
            ("触发", "裁定链 complete 且 deduction_json 为空"),
            ("并发", "串行，位于裁定链之后、三路转写之前"),
            ("重试", "默认 2 次总尝试（仅内容不合格才重试，上游网络失败不重试）"),
            ("落库", "checkpoint 写入 deduction_json"),
        ],
    ),
]
