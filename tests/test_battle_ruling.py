"""战场裁定书解析：最终胜负与公开理由。"""

from app.services.ability.battle_ruling import parse_battle_outcome
from app.services.nodes.ability.battle_ruling import BattleRuling, render_battle_ruling


def test_render_uses_winner_not_challenger_default():
    ruling = BattleRuling(
        winner="刻印",
        reason="挑战者倒在场上",
        timeline=["挑战者倒下，刻印仍站立。"],
        neutralized=[],
        observable=["一人倒下，另一人仍站立。"],
    )
    text = render_battle_ruling(ruling)
    assert "结果：挑战者未达成胜利条件" in text
    assert "胜方：刻印" in text


def test_render_no_winner_is_not_achieved():
    ruling = BattleRuling(
        winner="无",
        reason="双方均未达成",
        timeline=["双方均站立。"],
        neutralized=[],
        observable=["双方均站立。"],
    )
    assert "结果：挑战者未达成胜利条件" in render_battle_ruling(ruling)


def test_parse_achieved():
    report = "【战场裁定书｜终审】\n结果：挑战者达成胜利条件\n关键：一击致命\n时间线：\n1. ..."
    assert parse_battle_outcome(report) == (True, "一击致命")


def test_parse_not_achieved():
    report = "【战场裁定书｜终审】\n结果：挑战者未达成胜利条件\n关键：双方均无有效手段\n时间线：\n1. ..."
    assert parse_battle_outcome(report) == (False, "双方均无有效手段")


def test_parse_without_marker_falls_back():
    assert parse_battle_outcome("【逐对裁定】\n1. 碰撞：...") == (None, None)
    assert parse_battle_outcome("") == (None, None)
