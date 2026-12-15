
from app.services.scenario.views import public_cards, public_guess_rounds


def test_public_guess_payload_hides_missing_and_normalizes_uncertain_verdict():
    cards = public_cards(
        [
            {
                "index": 1,
                "cracked": False,
                "name": "不应公开",
                "missing": "不应公开",
                "verifies": [{"round": 1, "cracked": False, "valid": True, "missing": "内部"}],
                "feedback": [{"text": "范围", "verdict": "不能确定", "reason": "内部"}],
            },
            {"index": 2, "cracked": True, "name": "墨影", "effect": "留痕", "missing": ""},
        ]
    )
    assert cards == [
        {"index": 1, "cracked": False, "verifies": [{"round": 1, "cracked": False, "valid": True}],
         "feedback": [{"text": "范围", "verdict": "不确定", "round": None}]},
        {"index": 2, "cracked": True, "name": "墨影", "effect": "留痕"},
    ]

    rounds = public_guess_rounds(
        [{"id": "r1", "text": "全图", "comments": [{"index": 1, "items": [{"text": "范围", "verdict": "不能确定", "reason": "内部"}]}], "missing": "不应公开"}]
    )
    assert rounds[0]["comments"][0]["items"] == [{"text": "范围", "verdict": "不确定"}]
    assert "missing" not in str(rounds)
