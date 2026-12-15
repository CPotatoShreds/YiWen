"""预推演问题 schema：只约束多选题结构，不约束数量与类型。"""

import pytest
from pydantic import ValidationError

from app.services.nodes.ability.pre_deduction import (
    PreDeductionQuestion,
    PreDeductionQuestionSet,
)


def _question(key: str = "branch_one", **overrides) -> dict:
    data = {
        "key": key,
        "conflict": "水术是否挡下火术",
        "instructions": "水幕能否挡下这一击？",
        "options": {
            "blocked": "水幕挡下，火术首轮无效，刻印获得反击机会",
            "breaks": "火术突破水幕，挑战者占先并逼近胜利条件",
        },
    }
    data.update(overrides)
    return data


def test_valid_single_question_has_no_quantity_requirement():
    result = PreDeductionQuestionSet(questions=[_question()])
    assert len(result.questions) == 1
    assert result.questions[0].options["blocked"]


def test_many_questions_have_no_type_requirement():
    questions = [_question(key=f"branch_{index}") for index in range(10)]
    result = PreDeductionQuestionSet(questions=questions)
    assert len(result.questions) == 10


def test_rejects_empty_question_set():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(questions=[])


def test_rejects_duplicate_question_keys():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(), _question()]
        )


def test_rejects_single_option():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(options={"only": "只有一个分支"})]
        )


def test_rejects_empty_branch_description():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(options={"a": "分支一", "b": "   "})]
        )


def test_rejects_invalid_option_key():
    with pytest.raises(ValidationError):
        PreDeductionQuestionSet(
            questions=[_question(options={"Bad-Key": "分支一", "ok": "分支二"})]
        )


def test_rejects_invalid_question_key():
    with pytest.raises(ValidationError):
        PreDeductionQuestion(**_question(key="Bad-Key"))


@pytest.mark.parametrize(
    "branch", ["无法确定", "待定", "未定", "无法判定", "需裁定", "视情况而定", "unknown", "TBD"]
)
def test_rejects_deferring_option_branches(branch):
    with pytest.raises(ValidationError):
        PreDeductionQuestion(**_question(options={"a": "确定分支", "b": branch}))


def test_rejects_deferring_option_key():
    with pytest.raises(ValidationError):
        PreDeductionQuestion(**_question(options={"uncertain": "分支一", "b": "分支二"}))


def test_accepts_conservative_definite_branch():
    result = PreDeductionQuestion(
        **_question(options={"branch_a": "该效果不成立", "branch_b": "该效果成立"})
    )
    assert result.options["branch_a"] == "该效果不成立"
