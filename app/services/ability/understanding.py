"""奇术因果槽位服务：保存奇术后台异步生成结构化槽位并写回 `Ability.understanding`。

复用 `Ability.understanding` 字段（曾弃用，现重新启用）。槽位完全忠实于异闻师写下的效果
与详细解释，把用户描述的启动前置 / 运作机制 / 代价反噬归位到契相 / 显相 / 果相，判定是否「零相
空想」。当前逐对比对与战场裁定直接读奇术原文，槽位作为结构化解析留档，不参与裁定。
保存后由路由后台触发，失败静默（不阻塞奇术保存）。节点声明（提示词/schema/构建链）见
`nodes/ability/understanding`。
"""

import json

from app.db.base import async_session_factory
from app.models.ability import Ability
from app.services.llm.gateway import action_id, billing_scope, stage_settlement
from app.services.llm.reliability import ainvoke_with_reliability
from app.services.nodes.ability.understanding import (
    UNDERSTANDING_TEMPLATE,
    build_understanding_chain,
)


async def ensure_ability_understanding(ability_id: str) -> None:
    """生成并保存奇术因果槽位（紧凑 JSON 字符串）；失败静默（推演时退回原始字段）。"""
    async with async_session_factory() as db:
        ability = await db.get(Ability, ability_id)
        if ability is None or ability.owner_id is None or not (ability.name.strip() and ability.effect.strip()):
            return
        snapshot = ability.name, ability.effect, ability.detail
        with billing_scope(action_id("ability", ability_id), ability.owner_id) as billing:
            try:
                out = await ainvoke_with_reliability(
                    build_understanding_chain(),
                    UNDERSTANDING_TEMPLATE.format_messages(
                        name=snapshot[0], effect=snapshot[1], detail=snapshot[2],
                    ),
                    operation="understanding",
                    trace_context={"kind": "background", "trace_id": str(ability_id)},
                )
                await db.refresh(ability, with_for_update=True)
                if (ability.name, ability.effect, ability.detail) == snapshot:
                    ability.understanding = json.dumps(out.model_dump(), ensure_ascii=False)
                else:
                    billing.accepted.clear()
            except Exception:
                # A superseded/deleted ability or an invalid result cannot be billed.
                billing.accepted.clear()
            stage_settlement(db, billing, finish=True)
            await db.commit()
