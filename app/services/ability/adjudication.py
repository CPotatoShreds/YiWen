"""预推演分支裁决服务：分支问题生成 → Jev 取最高分支 → Liquid 重试 → 终审文本。

预推演节点只负责摆分支，不做裁定；Jev 对每个多选题直接取概率最高的分支，不设
置信阈值。裁定规则由维护者写在 `JEV_ADJUDICATION_RULES`（默认留空），本模块不
预设任何凭证裁定或绝对词降级理论。
"""

import json
from uuid import UUID

from app.core.logger import get_logger
from app.services.llm.decisions import (
    DecisionAnswer,
    DecisionConfigError,
    DecisionError,
    DecisionQuestion,
    DecisionResult,
    decide,
)
from app.services.llm.reliability import ainvoke_with_reliability
from app.services.nodes.ability.pre_deduction import (
    PreDeductionQuestion,
    PreDeductionQuestionSet,
    build_pre_deduction_llm,
)

logger = get_logger("adjudication")

# Jev 裁定规则：由维护者手写。留空时只送战场上下文与分支问题；填写后作为 state
# 前缀。预推演节点不承载裁定理论，规则只在这里进入 Jev/Liquid。
JEV_ADJUDICATION_RULES = ""


def _render_side(title: str, side: dict, strategy_label: str, strategy: str) -> str:
    lines = [
        f"【{title}】",
        f"角色：{side.get('character_name', '')}",
        f"简介：{side.get('character_bio', '')}",
        "奇术：",
    ]
    abilities = list(side.get("abilities", []))
    for index, ability in enumerate(abilities, 1):
        lines.append(f"{index}. {ability.get('name', '')}｜{ability.get('effect', '')}")
        detail = str(ability.get("detail", "")).strip()
        if detail:
            lines.append(f"   详细解释：{detail}")
    if not abilities:
        lines.append("（无奇术）")
    lines.append(f"{strategy_label}：{strategy or '（未填写）'}")
    return "\n".join(lines)


def render_battle_context(context: dict) -> str:
    """把 `_battle_context` 渲染成预推演 / Jev state / 推演共用的完整文本。"""
    challenger = (context.get("challengers") or [{}])[0]
    guardian = (context.get("defenders") or [{}])[0]
    return "\n\n".join(
        [
            f"【卷】{context.get('volume', '')}",
            f"【开场】\n{context.get('opening', '')}",
            f"【最高优先级规则】\n{context.get('rules', '')}",
            f"【挑战者胜利条件】\n{context.get('victory_condition', '')}",
            f"【胜利条件补充判定】\n{context.get('judgement_rules', '')}",
            _render_side("挑战者", challenger, "挑战者策略", str(context.get("action", ""))),
            _render_side("刻印", guardian, "刻印策略", str(context.get("brief", ""))),
        ]
    )


def battle_trace(challenge_id: UUID | None) -> dict:
    if challenge_id is None:
        return {"kind": "tutorial"}
    return {"kind": "scenario", "trace_id": str(challenge_id)}


async def generate_pre_deduction_questions(
    battle_context: str, challenge_id: UUID | None
) -> PreDeductionQuestionSet | None:
    """预演并列出分支问题；失败重试一次，仍失败返回 None。"""
    kwargs = {"battle_context": battle_context}
    for attempt in range(2):
        try:
            result = await ainvoke_with_reliability(
                build_pre_deduction_llm(),
                kwargs,
                operation="scenario_pre_deduction",
                max_retries=0,
                trace_context=battle_trace(challenge_id),
            )
        except Exception as exc:  # noqa: BLE001 - 问题生成失败降级为空问题集
            logger.warning(
                "pre_deduction_fail attempt=%d err=%.200s", attempt, str(exc) if challenge_id is not None else type(exc).__name__
            )
            result = None
        if isinstance(result, PreDeductionQuestionSet):
            return result
        logger.warning(
            "pre_deduction_invalid attempt=%d result=%s",
            attempt,
            type(result).__name__,
        )
    return None


def _to_decision_questions(
    questions: list[PreDeductionQuestion],
) -> dict[str, DecisionQuestion]:
    return {
        item.key: DecisionQuestion(
            type="choice", instructions=item.instructions, criteria=item.options
        )
        for item in questions
    }


def _resolve_one(
    question: PreDeductionQuestion, answer: DecisionAnswer | None
) -> dict:
    item = {
        "key": question.key,
        "conflict": question.conflict,
        "instructions": question.instructions,
        "options": question.options,
        "decision": None,
        "branch": None,
        "confidence": None,
        "resolved_by": "unresolved",
        "raw": json.loads(answer.model_dump_json()) if answer is not None else None,
    }
    if answer is None or answer.type != "choice":
        return item

    probabilities = answer.probabilities or {}
    if any(not 0 <= value <= 1 for value in probabilities.values()):
        return item
    if probabilities:
        chosen = max(probabilities, key=probabilities.get)
        confidence = probabilities[chosen]
    else:
        chosen = answer.choice
        confidence = None
    if chosen is None or chosen not in question.options:
        return item
    # 多选直接取最高概率分支，不设置信阈值；confidence 只记录，不参与采信
    item["decision"] = chosen
    item["branch"] = question.options[chosen]
    item["confidence"] = confidence
    return item


def _render_adjudication(
    questions: list[PreDeductionQuestion], results: dict[str, dict]
) -> str:
    lines = ["【预推演分支终审｜推演必须照做】"]
    resolved_count = 0
    for question in questions:
        item = results[question.key]
        if item["decision"] is None:
            continue
        resolved_count += 1
        confidence = item.get("confidence")
        confidence_text = (
            f"{float(confidence):.2f}" if isinstance(confidence, (int, float)) else "n/a"
        )
        lines.append(
            f"{resolved_count}. {question.instructions} → {item['decision']}："
            f"{item['branch']}（置信 {confidence_text}，{item['resolved_by']}）"
        )
    unresolved = [item for item in questions if results[item.key]["decision"] is None]
    if unresolved:
        lines.append("【未决】")
        for question in unresolved:
            lines.append(
                f"- {question.instructions} → 推演不得将其作为胜负依据"
            )
    if resolved_count == 0 and not unresolved:
        lines.append("（本次未生成预推演分支；推演仅按卷面规则与原文写骨架。）")
    return "\n".join(lines)


async def _decide_batch(
    battle_context: str,
    questions: list[PreDeductionQuestion],
    challenge_id: UUID | None,
    *,
    model: str,
    operation: str,
) -> DecisionResult | None:
    state = battle_context
    rules = JEV_ADJUDICATION_RULES.strip()
    if rules:
        state = f"{rules}\n\n{state}"
    try:
        return await decide(
            state,
            _to_decision_questions(questions),
            model=model,
            operation=operation,
            trace_context=battle_trace(challenge_id),
        )
    except (DecisionConfigError, DecisionError) as exc:
        logger.warning(
            "decision_fail model=%s questions=%d err=%.200s",
            model,
            len(questions),
            str(exc) if challenge_id is not None else type(exc).__name__,
        )
    except Exception as exc:  # noqa: BLE001 - 决策层失败降级为未决，不阻断挑战
        logger.warning(
            "decision_unexpected model=%s questions=%d err=%.200s",
            model,
            len(questions),
            str(exc) if challenge_id is not None else type(exc).__name__,
        )
    return None


async def resolve_branches(
    question_set: PreDeductionQuestionSet, battle_context: str, challenge_id: UUID | None
) -> dict:
    """先问 Jev；未决题再问 Liquid；仍失败标 unresolved。"""
    questions = question_set.questions
    primary = await _decide_batch(
        battle_context,
        questions,
        challenge_id,
        model="primary",
        operation="scenario_jev_decision",
    )

    results: dict[str, dict] = {}
    unresolved_questions: list[PreDeductionQuestion] = []
    for question in questions:
        answer = primary.answers.get(question.key) if primary is not None else None
        item = _resolve_one(question, answer)
        if item["decision"] is not None:
            item["resolved_by"] = "jev"
        else:
            unresolved_questions.append(question)
        results[question.key] = item

    liquid = None
    if unresolved_questions:
        liquid = await _decide_batch(
            battle_context,
            unresolved_questions,
            challenge_id,
            model="challenger",
            operation="scenario_liquid_decision",
        )
        for question in unresolved_questions:
            answer = liquid.answers.get(question.key) if liquid is not None else None
            item = _resolve_one(question, answer)
            if item["decision"] is not None:
                item["resolved_by"] = "liquid"
            results[question.key] = item

    if liquid is not None:
        source = "jev+liquid"
    elif primary is not None:
        source = "jev"
    else:
        source = "decision_unavailable"

    ordered_results = [results[question.key] for question in questions]
    return {
        "questions": [question.model_dump() for question in questions],
        "answers": {
            item["key"]: item["raw"] for item in ordered_results if item["raw"] is not None
        },
        "results": ordered_results,
        "source": source,
        "model": primary.model if primary is not None else None,
        "fallback_model": liquid.model if liquid is not None else None,
        "unresolved": [
            question.key for question in questions if results[question.key]["decision"] is None
        ],
        "rendered": _render_adjudication(questions, results),
    }


async def build_adjudication(context: dict, challenge_id: UUID | None) -> dict:
    """prepare 站入口：预演战斗、列分支、交 Jev/Liquid 终审，产可落库的字典。"""
    battle_context = render_battle_context(context)
    question_set = await generate_pre_deduction_questions(battle_context, challenge_id)
    if question_set is None:
        return {
            "questions": [],
            "answers": {},
            "results": [],
            "source": "pre_deduction_failed",
            "model": None,
            "fallback_model": None,
            "unresolved": [],
            "rendered": (
                "【预推演分支终审｜推演必须照做】\n"
                "（本次未生成预推演分支；推演仅按卷面规则与原文写骨架。）"
            ),
        }
    return await resolve_branches(question_set, battle_context, challenge_id)
