"""推演骨架节点：把预推演分支终审收束成三份战斗大纲与挑战者过关判定。

小天下集是非对称玩法：只问「挑战者是否达成胜利条件」。达成即过关；未达成、
平局、难分伯仲、僵持不下、双方同时失败都算失败。本节点不按二人对战决出胜者。

三份大纲形式相同：主大纲（全知）、挑战者视角大纲、刻印视角大纲。主大纲送全局
转写，两份视角大纲分别送对应侧转写；侧大纲必须自行遮掩对方机制。
"""

from typing import Literal

from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import Runnable
from pydantic import BaseModel, Field

from app.services.nodes.registry import NodeSpec, build_node

_OUTCOME_LABELS = {
    "achieved": "挑战者达成",
    "failed": "挑战者未达成",
}


class BattleSkeleton(BaseModel):
    outcome: Literal["achieved", "failed"] = Field(
        description="挑战者是否达成胜利条件；平局/僵持/难分伯仲/双方同时失败均为 failed"
    )
    reason: str = Field(min_length=1, description="一句话说明挑战者过关或失败的关键")
    outline: list[str] = Field(
        min_length=3, max_length=6,
        description="3–6 条按时间顺序的主战斗大纲，合并关键节点与时间线",
    )
    challenger_outline: list[str] = Field(
        min_length=3, max_length=6,
        description="从挑战者视角能知道的同一场战斗大纲；不得含对手奇术名/机制/判定过程",
    )
    guardian_outline: list[str] = Field(
        min_length=3, max_length=6,
        description="从刻印视角能知道的同一场战斗大纲；不得含对手奇术名/机制/判定过程",
    )


BATTLE_SKELETON_SYSTEM_PROMPT = """你是小天下集的推演官。上游已经用 Jev 对预推演分支做出终审；你的任务不是重新裁定，而是把终审分支整理成三份战斗大纲，并判定挑战者是否过关。

【判定口径】
这不是二人对战决出胜者，而是「挑战者是否达成胜利条件」。
- 挑战者达成胜利条件 → outcome=achieved。
- 挑战者未达成、平局、难分伯仲、僵持不下、双方同时失败、挑战者失去战斗能力 → outcome=failed。
- 不得写成“刻印获胜”；只写挑战者过关或失败。reason 也只解释挑战者为什么达成/未达成。

【分支终审的效力】
- 标为已决的分支是终审：必须直接照写其结果，不得复核、不得重新比较、不得补充替代解释，也不得用“已知/公开/预料/提前知晓”推翻。
- 未决分支不得作为胜负依据；不得为未决分支补写致命结果，也不得自行替它选一个分支。
- 胜负只能由已决分支 + 卷面胜利条件推出，不得为了给出结果虚构事件。

【规则】
- 卷面规则最高优先级，任何奇术与策略都不能绕过。
- 双方除奇术与策略外是普通人；互不认识，不知道对方奇术。
- 奇术只产生原文明确支持的效果；不得扩展、削弱或临时添加。
- 时间线必须内部一致：前面写“被挡下/未命中/无效”，后面不得当作已造成伤害。

【三份大纲】
- outline：主战斗大纲，3-6 条，按时间顺序写“谁做了什么→结果如何”，合并关键节点与时间线；最后一条明确谁还站着/倒下，以及挑战者是否达成胜利条件。可以使用双方奇术名与机制。
- challenger_outline：挑战者视角大纲，3-6 条，只写挑战者自己能知道的事件与结果；不得出现对手奇术名、原理、机制、发动条件、代价、判定过程，也不得写对手私下行为或“没能/来不及”的反事实。可以写挑战者自己的奇术、亲历伤害与观察到的表象。
- guardian_outline：刻印视角大纲，3-6 条，规则与 challenger_outline 对称：只写刻印自己能知道的事件与结果，不得出现挑战者奇术名/机制/判定过程。

三份大纲必须描述同一场战斗，结局一致；侧大纲不得新增主大纲没有的事件，只能裁掉自己不该知道的信息。

【输出】
- outcome：achieved / failed。
- reason：一句话说明挑战者过关或失败的关键，不写对手未公开奇术名，不写判定过程。
- outline / challenger_outline / guardian_outline：各 3-6 条。"""

BATTLE_SKELETON_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", BATTLE_SKELETON_SYSTEM_PROMPT),
    ("user", """
完整战场信息：
{battle_context}

预推演分支终审：
{adjudication}

请输出挑战者过关判定、主大纲与双方视角大纲。"""),
])

SPEC = NodeSpec(
    id="scenario_battle_skeleton",
    template=BATTLE_SKELETON_TEMPLATE,
    max_tokens=1800,
    temperature=0,
    schema=BattleSkeleton,
)


def build_scenario_battle_skeleton_llm(llm_config: dict | None = None) -> Runnable:
    return build_node(SPEC, llm_config=llm_config)


def render_outline(outline: list[str]) -> str:
    """把一份大纲渲染成编号文本，供对应转写节点读取。"""
    return "\n".join(f"{index}. {item}" for index, item in enumerate(outline, 1))


def render_skeleton(skeleton: BattleSkeleton | dict) -> str:
    """把骨架渲染成全局转写可读的紧凑文本（只含主大纲）。"""
    data = skeleton.model_dump() if isinstance(skeleton, BaseModel) else skeleton
    outcome = str(data.get("outcome", "failed"))
    lines = [
        f"结果：{_OUTCOME_LABELS.get(outcome, outcome)}",
        f"关键：{data.get('reason', '')}",
        "主战斗大纲：",
        *[f"{index}. {item}" for index, item in enumerate(data.get("outline", []), 1)],
    ]
    return "\n".join(lines)
