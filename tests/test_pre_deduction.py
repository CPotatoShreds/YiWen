"""预推演问题 schema：只约束多选题结构，不约束数量与类型。"""

import pytest
from pydantic import ValidationError

from app.services.nodes.ability.pre_deduction import (
    PreDeductionQuestion,
    PreDeductionQuestionSet,
)


def _question(**overrides) -> dict:
    data = {
        "instructions": "水幕能否挡下这一击？",
        "options": [
            "水幕挡下，火术首轮无效，刻印获得反击机会",
            "火术突破水幕，挑战者占先并逼近胜利条件",
        ],
    }
    data.update(overrides)
    return data


def test_valid_single_question_has_no_quantity_requirement():
    result = PreDeductionQuestionSet(questions=[_question()])
    assert len(result.questions) == 1
    assert result.questions[0].options[0]


def test_many_questions_have_no_type_requirement():
    questions = [_question() for _ in range(10)]
    result = PreDeductionQuestionSet(questions=questions)
    assert len(result.questions) == 10


def test_rejects_empty_question_set():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(questions=[])


def test_rejects_single_option():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(options=["只有一个分支"])]
        )


def test_rejects_empty_branch_description():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(options=["分支一", "   "])]
        )


@pytest.mark.parametrize(
    "branch", ["无法确定", "待定", "未定", "无法判定", "需裁定", "视情况而定", "unknown", "TBD"]
)
def test_rejects_deferring_option_branches(branch):
    with pytest.raises(ValidationError):
        PreDeductionQuestion(**_question(options=["确定分支", branch]))


def test_accepts_conservative_definite_branch():
    result = PreDeductionQuestion(
        **_question(options=["该效果不成立", "该效果成立"])
    )
    assert result.options[0] == "该效果不成立"
