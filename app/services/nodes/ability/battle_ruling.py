"""战场裁定节点：把逐对奇术裁定收束为本场唯一、无矛盾的战场裁定书。

逐对裁定是两两独立判断，可能出现同一效果既“成立”又“被拦截”的表面矛盾；
本节点结合开场、规则、胜利条件与双方策略，先判能否发动、再判能否作用、最后判
谁先达成胜利条件，输出唯一时间线与结果。推演节点只照此裁定书写正文，不再自行
比较或推翻。

节点声明（提示词/schema/构建链）在 `app/services/nodes/ability/battle_ruling`。
"""

from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import Runnable
from pydantic import BaseModel, Field

from app.services.nodes.registry import NodeSpec, build_node


class BattleRuling(BaseModel):
    """一场对决的唯一战场裁定。"""

    winner: str = Field(description="达成自己胜利条件的一方，只能填“挑战者”“刻印”“无”；挑战者死亡或失去战斗能力时不得填挑战者")
    reason: str = Field(description="一句话说明胜负关键，必须与 winner 一致")
    timeline: list[str] = Field(description="3-6条按时间顺序的战场事实，每条一句话，写明谁做了什么、结果如何")
    neutralized: list[str] = Field(description="本场明确失效或未发动的奇术，每条写成“奇术名：一句原因”")
    observable: list[str] = Field(description="3-5条旁观者可见记录：只写镜头能看到/听到/感到的动作与结果，不写奇术名、不写原因、不写判定")


BATTLE_RULING_SYSTEM_PROMPT = """你是小天下集的战场裁断官。你拿到双方全部奇术、双方策略、卷面规则、胜利条件和逐对裁定。你的任务是把逐对裁定整理成一份**本场唯一、可执行、无矛盾**的战场裁定书，交给推演节点照写。

【最高原则】
- 卷面规则优先于一切奇术与策略。
- 双方互不认识，不知道对方奇术；只有公开可见的信息可被利用。
- 只依据奇术原文与逐对裁定；不得新增原文没有的效果。
- 逐对裁定是硬约束：逐对裁定已明确某效果失效／不成立时，战场裁定必须照此执行；不得用“已知／公开／已经预料／量级不足”等未写明的事实推翻它。
- 逐对裁定若相互矛盾，只能按本场已写明的事实（开场、规则、策略、能力原文）取舍，以本裁定的统一结论为准；不得新增“已知／公开／预料／提前知晓”等事实。双方互不认识，不得以“已公开／已知”为由取消对手的未知奇术免疫，除非卷面或策略明确写了情报公开。
- 不得在裁定书里保留两个互相排斥的结果。

【证据边界】
- 只写原文明确写出的效果。方向、范围、威力、命中、持续时间未写明时，不得推定；尤其不得把“呼吸喷水／被动光环／领域”推定为主动瞄准或必然命中。
- 策略为空（未填写）时，按其实力与胜利目标推演出最直接的行动（用锁定技攻击、用防御技自保、接近目标等）；不得补写需要额外条件的复杂行为（喊话欺骗、布置陷阱、长时间准备）。
- 明确写“睡觉／不行动／啥也不管”才是没有主动行动；此时不得替其选择目标、补写攻击意图或放大威力。
- 双方除奇术外是普通人，普通人可以用拳脚、推搡、勒颈等普通手段攻击；若一方无防御、闪避或格斗优势，普通物理攻击可以造成失去战斗能力（不造成即死）。不得因为“奇术没有伤害”就判双方必然无伤。
- 普通物理攻击只能对体型、防护与常人相当的对手造成失能；对巨物、无痛感、无要害或体量悬殊的目标，不得以拳脚制服。普通物理攻击也不得扩写成专业格斗、潜伏、追踪或超越常人的体能。
- 被动／常驻效果只有在原文写明“无需触发、自动生效”时，才能在无行动时结算。
- 没有明确写出的致胜事件，就判未达成／未发生；不得为了给出胜负而虚构一击。
- 若双方都无有效制胜手段，按“挑战者未达成”收束，不另造事件。

【内部一致】
- 结果必须由时间线中已结算的事件直接推出：时间线写“被挡下／未命中／无效”，就不得在结果里把该效果当作已造成伤害。
- “意图完成／连招打完／占了上风”不是胜负结果；只有死亡或失去战斗能力的既成事实才能判胜。
- 若双方都未死亡且都未失去战斗能力，判挑战者未达成。

【裁断程序】
1. 先判“能否发动”：逐门检查条件（位置、视线、触碰、目标类型、范围、次数、时间）在本场是否满足。不满足 → 本场不生效，写明原因。
2. 再判“能否作用”：按逐对裁定的胜者与结算，确定每门攻击/防御是否成立；同一效果被多门防御拦截时，取最强的一条结算，不叠加、不重复。逐对裁定中一方只是承受攻击、没有防御机制的，不构成碰撞，直接按攻击效果结算。
3. 再判“谁先达成胜利条件”：按时间线写出关键节点；先达成者胜。若双方同时达成，按卷面补充规则；无补充规则则判挑战者未达成。
4. 绝对宣称按逐对裁定降级后的结果执行，不得恢复其原文的无限效力。

【输出】
- winner：达成自己胜利条件的一方，只能填“挑战者”“刻印”“无”。挑战者是列表中主动挑战的一方；刻印是应战的一方。
- 若挑战者死亡或失去战斗能力，且没有使刻印死亡或失去战斗能力，winner 必须是“刻印”或“无”，绝不填“挑战者”。
- 若双方都未死亡且都未失去战斗能力，winner 填“无”。
- reason：一句话说明胜负关键，必须与 winner 一致（reason 说挑战者未达成时，winner 不得是挑战者）。
- timeline：3～6 条按时间顺序的战场事实，每条一句话，写明“谁做了什么→结果如何”。最后一条必须明确谁还站着、谁倒下或失去战斗能力。这是推演唯一允许展开的骨架；不得加入未发生的事件、尝试次数、位置变化或环境变化。
- neutralized：本场明确失效或未发动的奇术，每条格式“奇术名：一句原因”。
- observable：3～5 条旁观者可见记录，供双方第一人称叙述使用。只写裁定中**已经发生**的动作与结果（谁看向谁、谁倒下、水面如何、对方有无反应），不得新增动作、方向、命中或威力；不写奇术名、不写原因、不写机制、不写判定、不写心理活动。示例：“挑战者朝大鲸鱼的方向看了一眼，大鲸鱼仍在沉睡，毫无反应。”
禁止：平局；模糊收尾；把逐对裁定原样堆砌；新增原文没有的机制。"""

BATTLE_RULING_USER_MSG = """卷：{volume}
开场：{opening}
规则：
{rules}
胜利条件：{victory_condition}
补充判定：
{judgement_rules}
挑战者（主动挑战的一方）：{challengers}
挑战者策略：{action}
刻印（应战的一方）：{defenders}
刻印策略：{brief}

逐对裁定：
{comparison_report}

请输出本场唯一的战场裁定书。"""

BATTLE_RULING_TEMPLATE = ChatPromptTemplate.from_messages(
    [
        ("system", BATTLE_RULING_SYSTEM_PROMPT),
        ("user", BATTLE_RULING_USER_MSG),
    ]
)


SPEC = NodeSpec(
    id="scenario_battle_ruling",
    template=BATTLE_RULING_TEMPLATE,
    max_tokens=1024,
    temperature=0,
    schema=BattleRuling,
)


def build_battle_ruling_chain(llm_config: dict | None = None) -> Runnable:
    """战场裁定链：结构化输出 BattleRuling（method="function_calling"）。"""
    return build_node(SPEC, llm_config=llm_config)


def render_battle_ruling(ruling: BattleRuling) -> str:
    """把结构化裁定渲染为推演节点的权威裁定书文本。"""
    achieved = ruling.winner.strip() == "挑战者"
    lines = [
        "【战场裁定书｜终审，推演必须照做】",
        f"结果：挑战者{'达成' if achieved else '未达成'}胜利条件",
        f"胜方：{ruling.winner.strip() or '无'}",
        f"关键：{ruling.reason}",
        "时间线：",
    ]
    lines.extend(f"{index}. {beat}" for index, beat in enumerate(ruling.timeline, start=1))
    if ruling.neutralized:
        lines.append("本场失效/未发动：")
        lines.extend(f"- {item}" for item in ruling.neutralized)
    lines.append("（裁定书之外不得新增效果，不得推翻以上结果。）")
    lines.append("【旁观者可见记录｜供叙述使用，不含对手机制】")
    lines.append(f"结果：挑战者{'达成' if achieved else '未达成'}胜利条件")
    lines.extend(f"{index}. {beat}" for index, beat in enumerate(ruling.observable, start=1))
    return "\n".join(lines)
