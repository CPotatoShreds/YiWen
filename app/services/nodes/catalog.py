"""LLM 节点总览与版本指纹。

`NODES` 一处枚举全部活跃节点（各模块的 `NodeSpec`），`node_fingerprint` 产出
「提示词文本 + 模型参数 + schema + 实际模型标识」的 sha256 指纹——提示词或模型一变
即得新指纹，供比对缓存的版本段（ver）使用，旧指纹缓存自然失效。

依赖方向：本模块聚合各节点模块，节点模块只依赖 `registry`，无循环导入。
"""

import hashlib
import json

from langchain_core.prompts import ChatPromptTemplate

from app.services.nodes.ability.battle_ruling import SPEC as _BATTLE_RULING
from app.services.nodes.ability.pair_judge import SPEC as _ABILITY_PAIR
from app.services.nodes.ability.pre_deduction import SPEC as _PRE_DEDUCTION
from app.services.nodes.ability.understanding import SPEC as _UNDERSTANDING
from app.services.nodes.guess.matcher import SPEC_PAIR, SPEC_VERIFY
from app.services.nodes.registry import NodeSpec, resolve_model_id
from app.services.nodes.scenario.battle_skeleton import SPEC as _BATTLE_SKELETON
from app.services.nodes.scenario.deduction import SPEC as _DEDUCTION
from app.services.nodes.scenario.narration_challenger import SPEC as _NARRATION_CHALLENGER
from app.services.nodes.scenario.narration_global import SPEC as _NARRATION_GLOBAL
from app.services.nodes.scenario.narration_guardian import SPEC as _NARRATION_GUARDIAN

NODES: dict[str, NodeSpec] = {
    spec.id: spec
    for spec in (
        _DEDUCTION,
        _BATTLE_SKELETON,
        _NARRATION_GLOBAL,
        _NARRATION_CHALLENGER,
        _NARRATION_GUARDIAN,
        _PRE_DEDUCTION,
        _ABILITY_PAIR,
        _BATTLE_RULING,
        _UNDERSTANDING,
        SPEC_PAIR,
        SPEC_VERIFY,
    )
}


def _template_text(template: ChatPromptTemplate) -> str:
    """逐条 message 的模板原文拼接（未格式化），作为提示词指纹的输入。"""
    parts: list[str] = []
    for message in template.messages:
        text = getattr(getattr(message, "prompt", None), "template", None)
        parts.append(str(text if text is not None else getattr(message, "content", "")))
    return "\n".join(parts)


def node_fingerprint(node_id: str, llm_config: dict | None = None) -> str:
    """节点版本指纹：提示词 + 模型参数 + schema 名 + 实际模型标识 的 sha256。"""
    spec = NODES[node_id]
    payload = {
        "prompt": _template_text(spec.template),
        "thinking": spec.thinking,
        "max_tokens": spec.max_tokens,
        "temperature": spec.temperature,
        "schema": spec.schema.__name__ if spec.schema is not None else None,
        "model": resolve_model_id(llm_config),
    }
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()
