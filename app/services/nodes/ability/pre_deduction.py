"""预推演节点：从完整战场信息中预演战斗走向，列出会改变过程/结果的分支问题。

本节点只负责“摆分支”，不做任何裁定：每个问题都是多选题，选项本身就是互不相同的
分支走向。裁定规则由 Jev 侧维护者手写（见 `ability/adjudication.py` 的
`JEV_ADJUDICATION_RULES`），本提示词不承载凭证裁定或绝对词降级理论。
"""

import re

from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import Runnable
from pydantic import BaseModel, Field, model_validator

from app.services.nodes.registry import NodeSpec, build_node

_OPTION_KEY = re.compile(r"^[a-z][a-z0-9_]{1,40}$")

# 预推演只允许确定分支；这些词会把问题重新抛回下游，必须拒绝
_BANNED_OPTION_MARKERS = (
    "不确定",
    "待定",
    "未定",
    "无法确定",
    "无法判定",
    "无法判断",
    "需裁定",
    "待裁定",
    "视情况",
    "unknown",
    "uncertain",
    "tbd",
)


class PreDeductionQuestion(BaseModel):
    key: str = Field(pattern=r"^[a-z][a-z0-9_]{1,40}$", description="唯一的小写蛇形 key")
    conflict: str = Field(min_length=1, description="一句话描述战斗在这里从哪分叉")
    instructions: str = Field(min_length=1, description="可独立回答的完整多选问题")
    options: dict[str, str] = Field(
        description="分支 key → 分支走向：该分支下接下来发生什么、对谁有利、是否直接导致胜负"
    )

    @model_validator(mode="after")
    def validate_options(self) -> "PreDeductionQuestion":
        if len(self.options) < 2:
            raise ValueError("每题至少两个分支选项")
        for key, branch in self.options.items():
            if not _OPTION_KEY.fullmatch(key):
                raise ValueError(f"分支 key 非法：{key}")
            if not branch.strip():
                raise ValueError("分支走向不能为空")
            combined = f"{key} {branch}".lower()
            hit = next((marker for marker in _BANNED_OPTION_MARKERS if marker in combined), None)
            if hit is not None:
                raise ValueError(f"分支不能包含不确定/待定选项：{hit}")
        return self


class PreDeductionQuestionSet(BaseModel):
    questions: list[PreDeductionQuestion]

    @model_validator(mode="after")
    def validate_set(self) -> "PreDeductionQuestionSet":
        if not self.questions:
            raise ValueError("至少需要一个预推演问题")
        keys = [item.key for item in self.questions]
        if len(set(keys)) != len(keys):
            raise ValueError("问题 key 必须唯一")
        return self


PRE_DEDUCTION_SYSTEM_PROMPT = """你是小天下集的预推演官。你的任务不是裁定胜负，而是在推演之前把整场战斗在脑中走一遍，找出所有会让战斗走向分叉的关键点，并把它们写成多选题。每个选项必须预设一个明确的分支走向；如果所有问题都得到明确答案，推演官应当能够锁定整场战斗的过程与结果。

【工作方式】
1. 读完双方全部奇术、策略、卷面规则与胜利条件。
2. 按时间顺序预演：开场 → 双方依策略行动 → 关键碰撞/防御/反制 → 谁先达成胜利条件。遇到“如果 A 则走向 X，如果 B 则走向 Y”的地方，就是分叉点。
3. 对每个分叉点提一个多选题。选项不是抽象的“是/否”，而是互斥的分支走向：该分支下接下来发生什么、对谁有利、是否直接导致胜负。
4. 只问会改变后续过程或胜负的分叉；不要问规则原文已经确定的事实，不要问需要额外战斗过程才能知道的细节，不要编造原文没有的奇术效果。
5. 不裁定、不排序、不判断哪个分支更合理；你只负责把分支摆出来，裁定交给 Jev。
6. 问题数量不限，以“全部答完即可锁定整场战斗”为准；不要凑数，也不要漏掉真正会分叉的点。

【选项要求】
- 每题至少两个选项，选项 key 用小写蛇形。
- 每个选项用一句话写清：该分支下接下来发生什么、对谁有利、是否直接导致胜负。不能只写“成立/不成立”，也不要写成整段分析。
- 每个选项都必须是一个确定、可执行的分支走向。禁止生成“不确定 / 待定 / 未定 / 无法确定 / 无法判定 / 需裁定 / 视情况”这类回避性选项，也不要把问题抛回给下游。
- 如果原文确实留白，按最保守的可执行解释写成一个确定分支（例如“该效果不成立”“该效果不足以致命”“该动作不发生”），而不是写“无法确定”。
- 选项尽量穷尽真实可能；不要问“谁最终获胜”；最终胜负由后续推演根据你锁定的分支与胜利条件得出。
- 只列真正会改变过程或结果的分叉；如果整场只有两三个真正的分叉点，就只问两三个，不要为了覆盖而拆细。

【输出】
调用 PreDeductionQuestionSet 工具。每题写 key、conflict（一句话分叉点）、instructions（可独立回答的完整问题）、options（分支 key → 分支走向）。options 中不得出现不确定/待定类分支。"""

PRE_DEDUCTION_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", PRE_DEDUCTION_SYSTEM_PROMPT),
    ("user", "完整战场信息：\n{battle_context}\n\n请先预演整场战斗，再列出所有会改变过程或结果的分叉点。"),
])

SPEC = NodeSpec(
    id="scenario_pre_deduction",
    template=PRE_DEDUCTION_TEMPLATE,
    max_tokens=4096,
    temperature=0,
    schema=PreDeductionQuestionSet,
)


def build_pre_deduction_llm(llm_config: dict | None = None) -> Runnable:
    return build_node(SPEC, llm_config=llm_config)
