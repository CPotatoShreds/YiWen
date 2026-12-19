"""现役冻结提示词目录，供离线契约验证。"""

from app.services.nodes.ability.pre_deduction import SPEC as _PRE_DEDUCTION
from app.services.nodes.ability.understanding import SPEC as _UNDERSTANDING
from app.services.nodes.guess.matcher import SPEC_PAIR, SPEC_VERIFY
from app.services.nodes.registry import NodeSpec
from app.services.nodes.scenario.battle_skeleton import SPEC as _BATTLE_SKELETON
from app.services.nodes.scenario.decision_fallback import SPEC as _DECISION_FALLBACK
from app.services.nodes.scenario.narration_challenger import SPEC as _NARRATION_CHALLENGER
from app.services.nodes.scenario.narration_global import SPEC as _NARRATION_GLOBAL
from app.services.nodes.scenario.narration_guardian import SPEC as _NARRATION_GUARDIAN

NODES: dict[str, NodeSpec] = {
    spec.id: spec
    for spec in (
        _BATTLE_SKELETON,
        _NARRATION_GLOBAL,
        _NARRATION_CHALLENGER,
        _NARRATION_GUARDIAN,
        _PRE_DEDUCTION,
        _DECISION_FALLBACK,
        _UNDERSTANDING,
        SPEC_PAIR,
        SPEC_VERIFY,
    )
}
