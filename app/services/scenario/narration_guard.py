"""叙述知识边界：侧别信息隔离、对手名讳脱敏与泄露检测。

叙述由奇人第一人称讲述，只能知道自己的奇术、公开可见的对手表象与亲历结果。
推演全文虽作为输入以确认事件与胜负，但其中的对手机制不得进入叙述。本模块提供
纯函数：按侧别裁剪可见信息、脱敏对手奇术名、检测并清理越界句。
"""

import json
import re

# 判定性词汇：出现即说明叙述者在解释对手的机制，而不是讲亲历表象
_LEAK_PATTERNS = (
    "之所以",
    "优先级",
    "契相",
    "显相",
    "果相",
    "裁定",
    "比对",
    "不知道的奇术",
    "免疫",
    "压制",
    "无效化",
    "抵消",
)

_UNCONSCIOUS_PATTERNS = ("失去意识", "什么都不知道了", "昏了过去", "昏厥", "不省人事")
_REPEAT_PATTERNS = ("第二次", "第三次", "试过再", "再试", "反复", "连续", "又一次")

_LEAK_REGEX = (
    re.compile(r"因为[^。！？]{0,12}(不知道|不认得|在睡|愚笨|醉了|看不见)"),
    re.compile(r"(不认得|不知道|没见过|不了解)[^。！？]{0,10}(的东西|的奇术|的把式)[^。！？]{0,15}(无效|没用|伤不到|落空|跟风|不起作用)"),
    re.compile(r"(他|她|它|对方|对手|那人)[^。！？]{0,10}(没能|未能|来不及|本来可以)"),
    re.compile(r"(没能|未能|来不及)[^。！？]{0,8}(做出|使出|挡住|出手|反应|反击|闪避)"),
)

_SENTENCE_SPLIT = re.compile(r"(?<=[。！？!?；;])|\n+")

_OBSERVABLE_MARKER = "【旁观者可见记录｜供叙述使用，不含对手机制】"


def observable_record(report: str, fallback: str) -> str:
    """从战场裁定书取出旁观者可见记录；没有或过短时退回推演全文（由检测兜底）。"""
    if _OBSERVABLE_MARKER in report:
        section = report.split(_OBSERVABLE_MARKER, 1)[1].strip()
        if len(section) >= 20:
            return section
    return fallback


def redact_ability_names(text: str, names: list[str]) -> str:
    """把对手奇术名（两字及以上）替换为泛称，避免叙述直接复述名讳。

    单字名多为常用词，替换会破坏正文，交给提示词禁令与泄露检测兜底。
    """
    for name in sorted((name for name in names if len(name) >= 2), key=len, reverse=True):
        text = text.replace(name, "对方的奇术")
    return text


def find_leaks(
    text: str,
    opponent_names: list[str],
    *,
    allow_unconscious: bool = False,
    allow_repeats: bool = False,
) -> list[str]:
    """返回泄露证据列表（对手名讳、判定性措辞、虚构的重复/昏迷）；空列表表示通过。"""
    hits = [name for name in opponent_names if len(name) >= 2 and name in text]
    hits.extend(pattern for pattern in _LEAK_PATTERNS if pattern in text)
    if not allow_repeats:
        hits.extend(pattern for pattern in _REPEAT_PATTERNS if pattern in text)
    if not allow_unconscious:
        hits.extend(pattern for pattern in _UNCONSCIOUS_PATTERNS if pattern in text)
    hits.extend(match.group(0) for regex in _LEAK_REGEX for match in regex.finditer(text))
    return list(dict.fromkeys(hits))


def repair_instruction(hits: list[str]) -> str:
    """重写指令：点名越界内容，要求只保留可观察表象。"""
    evidence = "、".join(f"「{hit}」" for hit in hits[:8])
    return (
        "【重写要求】上一版出现了越界内容："
        f"{evidence}。\n"
        "请完全重写：只保留你亲历的可观察动作、声音、身体感受与结果；"
        "删除所有关于对手奇术名称、原理、条件、代价、未做出行为的句子；不要解释原因。"
        "若越界内容是次数词，删去重复尝试，只保留记录中的一次动作；"
        "若是昏迷描写，删去该段，除非记录明确写你失去意识。"
    )


def sanitize_narration(
    text: str,
    opponent_names: list[str],
    *,
    allow_unconscious: bool = False,
    allow_repeats: bool = False,
) -> str:
    """最后一道兜底：逐句删除含对手名讳、判定词、虚构重复或昏迷的句子。"""
    names = [name for name in opponent_names if len(name) >= 2]
    banned = list(_LEAK_PATTERNS)
    if not allow_repeats:
        banned.extend(_REPEAT_PATTERNS)
    if not allow_unconscious:
        banned.extend(_UNCONSCIOUS_PATTERNS)
    kept: list[str] = []
    for sentence in _SENTENCE_SPLIT.split(text):
        if not sentence or not sentence.strip():
            continue
        if any(name in sentence for name in names) or any(pattern in sentence for pattern in banned):
            continue
        if any(regex.search(sentence) for regex in _LEAK_REGEX):
            continue
        kept.append(sentence)
    return "".join(kept).strip()


def narration_info(*, scenario: dict, self_side: dict, opponent_side: dict) -> str:
    """按侧别裁剪叙述可见信息：己方面板 + 公开的对手身份，不含对手奇术。"""
    public_scenario = {
        key: scenario.get(key)
        for key in ("name", "subtitle", "introduction", "background", "victory_condition", "rules", "judgement_rules")
    }
    return json.dumps(
        {
            "scenario": public_scenario,
            "self": self_side,
            "opponent_public": {
                "character_name": opponent_side.get("character_name", ""),
                "character_bio": opponent_side.get("character_bio", ""),
            },
        },
        ensure_ascii=False,
    )
