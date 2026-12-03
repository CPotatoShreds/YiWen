"""小天下集 LLM 节点入口。"""

from app.services.nodes.scenario.battle_skeleton import (
    BattleSkeleton,
    build_scenario_battle_skeleton_llm,
    render_outline,
    render_skeleton,
)
from app.services.nodes.scenario.deduction import build_scenario_deduction_llm
from app.services.nodes.scenario.narration_challenger import (
    build_scenario_narration_challenger_stream_llm,
)
from app.services.nodes.scenario.narration_global import (
    build_scenario_narration_global_stream_llm,
)
from app.services.nodes.scenario.narration_guardian import (
    build_scenario_narration_guardian_stream_llm,
)

__all__ = [
    "BattleSkeleton",
    "build_scenario_battle_skeleton_llm",
    "build_scenario_deduction_llm",
    "build_scenario_narration_challenger_stream_llm",
    "build_scenario_narration_global_stream_llm",
    "build_scenario_narration_guardian_stream_llm",
    "render_outline",
    "render_skeleton",
]
