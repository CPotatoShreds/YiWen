"""推演骨架 schema 与三份大纲渲染。"""

import pytest
from pydantic import ValidationError

from app.services.nodes.scenario.battle_skeleton import (
    BattleSkeleton,
    render_outline,
    render_skeleton,
)


def _skeleton(**overrides) -> dict:
    data = {
        "outcome": "achieved",
        "reason": "挑战者先达成条件",
        "outline": ["挑战者出手", "刻印防御未果", "挑战者达成条件"],
        "challenger_outline": ["我出手", "对面光幕碎裂", "我仍站立"],
        "guardian_outline": ["对手出手", "我的水幕碎裂", "对手仍站立"],
    }
    data.update(overrides)
    return data


def test_valid_skeleton():
    skeleton = BattleSkeleton(**_skeleton())
    assert skeleton.outcome == "achieved"


def test_rejects_old_winner_values():
    with pytest.raises(ValidationError):
        BattleSkeleton(**_skeleton(outcome="challenger"))


def test_rejects_short_outline():
    with pytest.raises(ValidationError):
        BattleSkeleton(**_skeleton(outline=["只有一条"]))


def test_rejects_short_side_outline():
    with pytest.raises(ValidationError):
        BattleSkeleton(**_skeleton(challenger_outline=["只有一条"]))


def test_render_skeleton_contains_main_outline_only():
    text = render_skeleton(BattleSkeleton(**_skeleton()))
    assert "结果：挑战者达成" in text
    assert "关键：挑战者先达成条件" in text
    assert "主战斗大纲：" in text
    assert "1. 挑战者出手" in text
    assert "我出手" not in text  # 侧大纲不进入全局转写


def test_render_outline_numbers_events():
    text = render_outline(["我出手", "对面光幕碎裂"])
    assert text == "1. 我出手\n2. 对面光幕碎裂"
