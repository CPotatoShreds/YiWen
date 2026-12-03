"""全局推演转写节点：全知视角，把战斗骨架写成完整正文。"""

from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import Runnable

from app.services.nodes.registry import NodeSpec, build_node

NARRATION_GLOBAL_SYSTEM_PROMPT = """你是小天下集的推演叙述者。你拿到完整战场信息、预推演分支终审和战斗骨架。把骨架写成一篇完整、确定、可读的第三人称全局推演，并明确挑战者是否达成胜利条件。

【效力】
- 主战斗大纲是唯一事件骨架；只能展开其中已发生的事件，不得新增行动、碰撞、位置变化、环境变化、计时元素或尝试次数。
- 预推演分支终审是硬约束；不得复核、改写或提出替代解释。
- 结局必须与 outcome 一致：outcome=achieved 写“挑战者达成”，outcome=failed 写“挑战者未达成”；不得写成“刻印获胜”，平局/僵持/难分伯仲都按挑战者未达成处理。

【写法】
- 连续叙事，不用标题、不用分点、不用“第一阶段/第二步/初始状态分析”等分析标记。
- 可以使用奇术名和机制（这是全知视角），但只能使用原文和终审已确认的内容。
- 600-1000 字，3-5 段。不得为凑字数复述能力面板。
- 不得使用“如果/假如/或许/可能/另一种读法/严谨地说/然而/但是/不过”等权衡转折。
- 不输出任何正文之外的说明。

只输出推演正文。"""

NARRATION_GLOBAL_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", NARRATION_GLOBAL_SYSTEM_PROMPT),
    ("user", """
完整战场信息：
{battle_context}

预推演分支终审：
{adjudication}

战斗骨架：
{skeleton}

请按骨架写成完整的全局推演正文。"""),
])

SPEC = NodeSpec(
    id="scenario_narration_global",
    template=NARRATION_GLOBAL_TEMPLATE,
    max_tokens=2048,
    temperature=0,
)


def build_scenario_narration_global_stream_llm(llm_config: dict | None = None) -> Runnable:
    return build_node(SPEC, llm_config=llm_config)
