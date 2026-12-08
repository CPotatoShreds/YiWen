"""预推演分支裁决：取最高概率分支、Liquid 只重试未决题、Jev 规则前缀。"""

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services.ability import adjudication
from app.services.llm.decisions import DecisionAnswer, DecisionConfigError, DecisionError
from app.services.nodes.ability.pre_deduction import (
    PreDeductionQuestion,
    PreDeductionQuestionSet,
)


def _question(key: str = "branch_one", options: dict | None = None) -> PreDeductionQuestion:
    return PreDeductionQuestion(
        key=key,
        conflict="水术是否挡下火术",
        instructions="水幕能否挡下这一击？",
        options=options
        or {
            "blocked": "水幕挡下，火术首轮无效，刻印获得反击机会",
            "breaks": "火术突破水幕，挑战者占先并逼近胜利条件",
        },
    )


def _result(answers: dict, model: str = "typesafe/jev-1.14-20261014"):
    return SimpleNamespace(answers=answers, model=model)


def test_render_battle_context_includes_sides_and_strategies():
    context = {
        "volume": "测试卷",
        "opening": "结界开场",
        "rules": "- 不得离开结界",
        "victory_condition": "让对方失去战斗能力",
        "judgement_rules": "- 同时失去能力判负",
        "challengers": [
            {
                "character_name": "甲",
                "character_bio": "挑战者简介",
                "abilities": [{"name": "火术", "effect": "喷火", "detail": "短距"}],
            }
        ],
        "action": "挑战者策略",
        "defenders": [
            {
                "character_name": "乙",
                "character_bio": "刻印简介",
                "abilities": [{"name": "水术", "effect": "控水"}],
            }
        ],
        "brief": "刻印策略",
    }
    text = adjudication.render_battle_context(context)
    assert "火术" in text and "水术" in text
    assert "挑战者策略" in text and "刻印策略" in text
    assert "让对方失去战斗能力" in text


def test_choice_takes_highest_probability_even_if_answer_disagrees():
    question = _question()
    answer = DecisionAnswer(
        type="choice",
        choice="blocked",
        probabilities={"blocked": 0.2, "breaks": 0.8},
    )
    item = adjudication._resolve_one(question, answer)
    assert item["decision"] == "breaks"
    assert item["confidence"] == 0.8
    assert item["branch"] == question.options["breaks"]


def test_choice_has_no_confidence_threshold():
    question = _question()
    answer = DecisionAnswer(
        type="choice",
        choice="blocked",
        probabilities={"blocked": 0.51, "breaks": 0.49},
    )
    item = adjudication._resolve_one(question, answer)
    assert item["decision"] == "blocked"


def test_choice_without_probabilities_uses_answer_choice():
    question = _question()
    answer = DecisionAnswer(type="choice", choice="breaks")
    item = adjudication._resolve_one(question, answer)
    assert item["decision"] == "breaks"
    assert item["confidence"] is None


def test_invalid_branch_and_refusal_are_unresolved():
    question = _question()
    invalid = DecisionAnswer(type="choice", choice="not_an_option")
    refused = DecisionAnswer(type="refusal")
    assert adjudication._resolve_one(question, invalid)["decision"] is None
    assert adjudication._resolve_one(question, refused)["decision"] is None
    wrong_type = DecisionAnswer(type="score", choice="blocked")
    assert adjudication._resolve_one(question, wrong_type)["decision"] is None
    nonfinite = DecisionAnswer(type="choice", probabilities={"blocked": float("nan")})
    item = adjudication._resolve_one(question, nonfinite)
    assert item["decision"] is None and item["raw"]["probabilities"] == {"blocked": None}


async def test_resolve_branches_retries_only_unresolved_with_liquid():
    first = _question()
    second = _question(key="branch_two")
    primary = _result(
        {
            "branch_one": DecisionAnswer(
                type="choice", choice="blocked",
                probabilities={"blocked": 0.9, "breaks": 0.1},
            ),
            "branch_two": DecisionAnswer(type="choice", probabilities={"impossible": 0.99, "blocked": 0.01}),
        }
    )
    liquid = _result(
        {
            "branch_two": DecisionAnswer(
                type="choice", choice="breaks",
                probabilities={"breaks": 0.8, "blocked": 0.2},
            )
        },
        model="liquid/d1.2-ultra-20261116",
    )
    mocked = AsyncMock(side_effect=[primary, liquid])

    with patch.object(adjudication, "decide", mocked):
        result = await adjudication.resolve_branches(
            PreDeductionQuestionSet(questions=[first, second]), "战场上下文", uuid.uuid4()
        )

    assert result["source"] == "jev+liquid"
    assert result["unresolved"] == []
    assert mocked.await_count == 2
    assert [call.kwargs["operation"] for call in mocked.await_args_list] == [
        "scenario_jev_decision", "scenario_liquid_decision",
    ]
    retried = mocked.await_args_list[1].args[1]
    assert set(retried) == {"branch_two"}
    assert "水幕挡下" in result["rendered"]
    assert "未决" not in result["rendered"]


async def test_resolve_branches_degrades_when_both_models_fail():
    first = _question()
    second = _question(key="branch_two")
    mocked = AsyncMock(
        side_effect=[
            DecisionConfigError("未配置 key"),
            DecisionError("op", 1, RuntimeError("liquid down")),
        ]
    )

    with patch.object(adjudication, "decide", mocked):
        result = await adjudication.resolve_branches(
            PreDeductionQuestionSet(questions=[first, second]), "战场上下文", uuid.uuid4()
        )

    assert result["source"] == "decision_unavailable"
    assert set(result["unresolved"]) == {first.key, second.key}
    assert "推演不得将其作为胜负依据" in result["rendered"]


async def test_generate_pre_deduction_questions_retries_once():
    valid = PreDeductionQuestionSet(questions=[_question()])
    mocked = AsyncMock(side_effect=[None, valid])

    with (
        patch.object(adjudication, "build_pre_deduction_llm", lambda: object()),
        patch.object(adjudication, "ainvoke_with_reliability", mocked),
    ):
        result = await adjudication.generate_pre_deduction_questions(
            "战场上下文", uuid.uuid4()
        )

    assert result is valid
    assert mocked.await_count == 2


async def test_generate_pre_deduction_questions_returns_none_after_two_failures():
    mocked = AsyncMock(return_value=None)

    with (
        patch.object(adjudication, "build_pre_deduction_llm", lambda: object()),
        patch.object(adjudication, "ainvoke_with_reliability", mocked),
    ):
        result = await adjudication.generate_pre_deduction_questions(
            "战场上下文", uuid.uuid4()
        )

    assert result is None
    assert mocked.await_count == 2


async def test_build_adjudication_marks_pre_deduction_failure():
    with patch.object(
        adjudication, "generate_pre_deduction_questions", AsyncMock(return_value=None)
    ):
        result = await adjudication.build_adjudication({}, uuid.uuid4())

    assert result["source"] == "pre_deduction_failed"
    assert "未生成预推演分支" in result["rendered"]


async def test_jev_rules_are_prefixed_to_state():
    question = _question()
    fake_result = _result({})
    mocked = AsyncMock(return_value=fake_result)

    with (
        patch.object(adjudication, "JEV_ADJUDICATION_RULES", "手写裁定规则"),
        patch.object(adjudication, "decide", mocked),
    ):
        await adjudication._decide_batch(
            "战场上下文",
            [question],
            uuid.uuid4(),
            model="primary",
            operation="op",
        )

    assert mocked.await_args.args[0] == "手写裁定规则\n\n战场上下文"
