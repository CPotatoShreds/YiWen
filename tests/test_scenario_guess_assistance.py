
from app.services.scenario.views import public_cards, public_guess_rounds


def test_public_verification_history_exposes_only_identity_order_and_boolean():
    payload = public_cards([{
        "index": 1, "cracked": False,
        "verifies": [{"id": "verify-1", "round": 2, "created_at": "2026-11-16T01:00:00", "cracked": False, "missing": "秘密条件", "reason": "内部分析"}, "old-invalid"],
    }])
    assert payload[0]["verifies"] == [{"id": "verify-1", "round": 2, "created_at": "2026-11-16T01:00:00", "cracked": False}]
    assert "秘密条件" not in str(payload)
    assert "内部分析" not in str(payload)


def test_public_verification_keeps_valid_flag_and_drops_malformed_entries():
    payload = public_cards([{
        "index": 1, "cracked": False,
        "verifies": [
            {"id": "verify-failed", "round": 2, "created_at": "2026-11-16T01:00:00", "cracked": False, "valid": False, "missing": "秘密条件", "reason": "内部分析"},
            {"id": "bad-round", "round": "2", "cracked": False},
            {"id": "bad-cracked", "round": 2, "cracked": "false"},
            {"id": "bad-valid", "round": 2, "cracked": False, "valid": "yes"},
            {"id": 123, "round": 3, "cracked": True, "valid": True},
            "old-invalid",
        ],
    }])
    assert payload[0]["verifies"] == [
        {"id": "verify-failed", "round": 2, "created_at": "2026-11-16T01:00:00", "cracked": False, "valid": False},
        {"round": 3, "cracked": True, "valid": True},
    ]
    assert "秘密条件" not in str(payload)
    assert "内部分析" not in str(payload)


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
