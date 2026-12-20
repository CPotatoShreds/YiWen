"""Battle chain metadata, part 1: source, pre-deduction and Decisions API chain."""

from __future__ import annotations

from meta_common import info_lines, llm_node, plain_node
from samples import BATTLE_CONTEXT

NODES = [
    plain_node(
        nid="src_battle",
        kind="source",
        label="对局快照",
        sub="scenario_challenge_runs",
        kicker="输入",
        summary="挑战者提交策略时 Go 同事务保存的对局快照与策略；预推演、骨架、三路转写都从这里取 battleContext(c)。",
        x=36,
        y=204,
        w=152,
        h=76,
        group="g_battle",
        info={
            "lines": info_lines(
                ("来源", "提交策略时的对局事务（上下文 context）"),
                ("核心内容", "scenario_snapshot、challenger_snapshot、roster_snapshot，以及 messages 中挑战者的策略"),
                ("策略读取", "strategyOf(c)：取 messages 里 role=challenger 的 text"),
            ),
            "code": "battleContext(c)  // gateway/battle.go:55",
        },
    ),
    llm_node(
        nid="scenario_pre_deduction",
        label="预推演 · 分叉问题集",
        kicker="对局 · 01",
        summary="正式推演前把整场战斗在脑中走一遍，把所有会改变走向或胜负的分叉点写成互斥分支的多选题。",
        x=228,
        y=192,
        inputs={
            "battle_context": {
                "origin": "当前对局快照（卷面 + 双方奇人 / 奇术 + 策略）",
                "builder": "battleContext(c) · gateway/battle.go:55",
                "ref": "gateway/battle.go:55-90",
                "format": "固定七段纯文本，段间空行：\n【卷】name\n【开场】background\n【最高优先级规则】逐条 `- 规则`\n【挑战者胜利条件】victory_condition\n【胜利条件补充判定】逐条 `- 规则`\n【挑战者】/【刻印】角色、简介、奇术（`1. 名｜效果`，有详细解释则下一行 `   详细解释：…`）、策略\n空规则回落为（无额外规则）；空判定回落为（无补充判定）；无奇术写（无奇术）。",
                "sample": BATTLE_CONTEXT,
                "hint": "渲染规则：`{{` → `{`、`}}` → `}`、`{name}` → 输入值；任一占位符缺输入时 Render 返回 missing prompt input。",
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → 读 questions[]",
            "validate": "至少 1 题；每题 instructions 非空且 options ≥ 2；任一选项为空或命中「不确定 / 待定 / 未定 / 无法确定 / 无法判定 / 无法判断 / 需裁定 / 待裁定 / 视情况 / unknown / uncertain / tbd」即整次返回作废。",
            "normalize": "buildQuestions() 把第 i 题编为 key=q{i+1}，第 j 个选项编为 o{j+1}，初始化 adjudicationState(stage=jev)。",
            "consumers": [
                {"node": "scenario_jev_decision", "how": "questions 批次作为 criteria 选项进入 Jev"},
                {"node": "scenario_battle_skeleton", "how": "经 adjudication.rendered 注入 {adjudication}"},
            ],
            "failure": "内容校验失败默认再试一次（2 次总尝试）；仍失败则整局 failed。",
        },
        schedule=[
            ("触发", "battle job 开始且 adjudication_json 为空"),
            ("调用次数", "每局 1 次（内容不合格最多 2 次总尝试）"),
            ("并发", "串行，位于裁定链之前"),
            ("落库", "saveAdjudication() 写入 scenario_challenge_runs.adjudication_json"),
        ],
    ),
    plain_node(
        nid="scenario_jev_decision",
        kind="external",
        label="Jev 终审",
        sub="Decisions API · primary",
        kicker="裁定链 · ①",
        summary="直连 Decisions API（primary 角色）对全部未决题批量选择分支，返回的答案写回 adjudication。",
        x=532,
        y=84,
        w=236,
        h=100,
        group="g_battle",
        info={
            "lines": info_lines(
                ("角色", "primary（平台主模型方案）"),
                ("调用时机", "stage=jev：预推演产出后立刻执行，只发尚未决的题"),
                ("重试路径", "未决题进入 stage=jev_retry，再用 primary 请求一次"),
                ("直连", "不经过 Bifrost；Decisions 原生请求与响应格式（gateway/inference.go::direct）"),
            ),
            "request": (
                'POST DecisionURL\n'
                '{\n'
                '  "state": "<battleContext(c) 全文>",\n'
                '  "questions": {\n'
                '    "q1": {\n'
                '      "type": "choice",\n'
                '      "instructions": "挑战者第一剑是否被青灯挡下？",\n'
                '      "criteria": {\n'
                '        "o1": "剑弧被灯火偏转，只削断灯柄",\n'
                '        "o2": "月弧正面命中，顾青灯倒地"\n'
                '      }\n'
                '    }\n'
                '  }\n'
                '}'
            ),
            "response": (
                '{\n'
                '  "model": "…",\n'
                '  "answers": {\n'
                '    "q1": { "type": "choice", "choice": "o1",\n'
                '            "probabilities": { "o1": 0.82, "o2": 0.18 } }\n'
                '  }\n'
                '}'
            ),
            "note": "choose() 要求 type=choice 且 choice 落在该题 options 内；带 probabilities 时取概率最大（并列取字典序小）的 key。网络失败或答案不合法不抛错，只把题留给下一级。",
        },
    ),
    plain_node(
        nid="scenario_jev_retry_decision",
        kind="external",
        label="Jev 重试",
        sub="Decisions API · primary_retry",
        kicker="裁定链 · ②",
        summary="只把 Jev 首轮仍未决的题再用 primary 角色请求一次；仍有未决才降级 Liquid。",
        x=532,
        y=204,
        w=236,
        h=100,
        group="g_battle",
        info={
            "lines": info_lines(
                ("角色", "primary（与首轮同一角色）"),
                ("触发", "stage=jev 结束后仍存在未决题"),
                ("step", "primary_retry"),
                ("后续", "仍有未决 → stage=liquid"),
            ),
            "request": "请求体结构与 Jev 相同，questions 只含 unresolved() 的题。",
            "response": "响应结构同 Jev；成功解决的题记为 resolved_by=jev。",
            "note": "两轮 Jev 的 step 不同（primary / primary_retry），账本与重放按 step 区分。",
        },
    ),
    plain_node(
        nid="scenario_liquid_decision",
        kind="external",
        label="Liquid 复核",
        sub="Decisions API · challenger",
        kicker="裁定链 · ③",
        summary="只对仍未决的题请求 Liquid（challenger 角色）；Liquid 仍无法给出 choice 的题交给兜底 LLM。",
        x=532,
        y=324,
        w=236,
        h=100,
        group="g_battle",
        info={
            "lines": info_lines(
                ("角色", "challenger"),
                ("触发", "stage=liquid：Jev 两轮后仍有未决题"),
                ("step", "challenger"),
                ("后续", "仍有未决 → stage=fallback，逐题调用 scenario_decision_fallback"),
            ),
            "request": "同 Jev 请求结构，questions 只含本轮仍未决的题。",
            "response": "同 Jev；成功解决的题记 resolved_by=liquid，Source 记为 jev+liquid。",
            "note": "所有成功解答（jev / liquid / fallback_llm）的题都会进入 adjudication.rendered。",
        },
    ),
]
