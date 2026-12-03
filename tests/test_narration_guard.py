"""叙述知识边界：侧别信息裁剪、对手名讳脱敏、泄露检测与逐句清理。"""

from app.services.scenario.narration_guard import (
    find_leaks,
    narration_info,
    observable_record,
    redact_ability_names,
    sanitize_narration,
)


def test_redact_only_multi_char_names():
    text = "他使出「死亡之眼」，又念了一声「鱼」。"
    cleaned = redact_ability_names(text, ["死亡之眼", "鱼"])
    assert "死亡之眼" not in cleaned
    assert "对方的奇术" in cleaned
    assert "「鱼」" in cleaned  # 单字名替换会破坏正文，交给提示词与检测兜底


def test_find_leaks_reports_names_and_causal_phrases():
    hits = find_leaks("我赢了，因为他之所以没能挡住，是因为那门死亡之眼。", ["死亡之眼", "鱼"])
    assert "死亡之眼" in hits
    assert "之所以" in hits
    assert any("没能" in hit for hit in hits)


def test_find_leaks_reports_self_state_as_cause():
    hits = find_leaks("他打不中我，因为我不认得他使的把式。", [])
    assert hits
    assert find_leaks("我不认得那个人，只看得见他的斗笠。", []) == []
    assert find_leaks("我不认得的东西落到我身上，跟风刮过差不多。", [])


def test_clean_narration_passes():
    assert find_leaks("我挥剑斩下，对方的刀锋滑开，我手腕发麻。", ["死亡之眼"]) == []


def test_find_leaks_reports_invented_blackout_and_repeats():
    assert find_leaks("后来我就什么都不知道了。", [])
    assert find_leaks("我试过再望一次。", [])
    assert find_leaks("后来我就什么都不知道了。", [], allow_unconscious=True) == []
    assert find_leaks("第二次，我凝神再指。", [])
    assert find_leaks("第二次，我凝神再指。", [], allow_repeats=True) == []


def test_sanitize_drops_only_offending_sentences():
    text = "我冲上前去。他之所以失败，是因为那门死亡之眼。我收剑站定。"
    cleaned = sanitize_narration(text, ["死亡之眼"])
    assert "我冲上前去。" in cleaned
    assert "我收剑站定。" in cleaned
    assert "死亡之眼" not in cleaned


def test_observable_record_prefers_marked_section():
    report = (
        "【战场裁定书】\n时间线：\n1. 含机制\n"
        "【旁观者可见记录｜供叙述使用，不含对手机制】\n结果：挑战者未达成胜利条件\n1. 一人望向前方。\n"
    )
    assert observable_record(report, "兜底") == "结果：挑战者未达成胜利条件\n1. 一人望向前方。"
    assert observable_record("没有标记", "兜底") == "兜底"


def test_narration_info_hides_opponent_abilities():
    info = narration_info(
        scenario={"name": "封喉卷", "background": "结界"},
        self_side={"character_name": "我", "abilities": [{"name": "剑", "effect": "斩击"}]},
        opponent_side={"character_name": "他", "character_bio": "沉默", "abilities": [{"name": "盾", "effect": "无敌"}]},
    )
    assert "斩击" in info
    assert "无敌" not in info
    assert "沉默" in info
