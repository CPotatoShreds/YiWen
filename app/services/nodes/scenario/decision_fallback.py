"""兜底裁定节点：Jev/Liquid 仍有未决题时，让普通 chat 模型逐题选择最可能的分支。

输入只有一道预推演问题及其选项 key，不携带完整战场信息；输出只允许工具调用
`DecisionFallback`，给出一个合法选项 key。
"""

from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel, Field

from app.services.nodes.registry import NodeSpec


class DecisionFallback(BaseModel):
    choice: str = Field(min_length=1, description="最可能的分支选项 key，例如 o1")


DECISION_FALLBACK_SYSTEM_PROMPT = """你是小天下集的兜底裁定官。上游 Jev 与 Liquid 未能对这道预推演多选题给出可用答案，请你只根据题面与选项语义，选择最可能成立的分支走向。

【规则】
- 每一道题只有一个问题文本和若干分支选项；选项自带 key（o1、o2……），你必须从中选择且只能选择一个。
- 选择你认为最可能发生、最符合题面因果关系与规则约束的分支，不要解释理由。
- 不得新造选项 key，不得回答选项之外的内容，不得输出段落或分析。

【输出】
调用 DecisionFallback 工具，choice 字段填所选选项的 key（例如 o1）。"""

DECISION_FALLBACK_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", DECISION_FALLBACK_SYSTEM_PROMPT),
    ("user", "问题：{question}\n\n选项：\n{options}\n\n请选择最可能的选项 key。"),
])

SPEC = NodeSpec(
    id="scenario_decision_fallback",
    template=DECISION_FALLBACK_TEMPLATE,
    max_tokens=128,
    temperature=0,
    schema=DecisionFallback,
)
