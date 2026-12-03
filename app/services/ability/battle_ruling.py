"""战场裁定服务：逐对裁定 → 唯一的战场裁定书（推演节点的权威输入）。

逐对裁定按奇术对独立计算，两两之间可能给出表面矛盾（同一效果既成立又被拦截）。
本服务在比对阶段末尾做一次全局收束，失败的裁定退回逐对裁定文本，绝不阻断挑战。
"""

from uuid import UUID

from app.core.logger import get_logger
from app.services.llm.reliability import ainvoke_with_reliability
from app.services.nodes.ability.battle_ruling import (
    build_battle_ruling_chain,
    render_battle_ruling,
)

logger = get_logger("battle_ruling")

NODE_ID = "scenario_battle_ruling"

_RESULT_TRUE = "结果：挑战者达成胜利条件"
_RESULT_FALSE = "结果：挑战者未达成胜利条件"


def parse_battle_outcome(report: str) -> tuple[bool | None, str | None]:
    """从战场裁定书解析最终胜负与关键理由；无裁定书标记时返回 (None, None)。

    裁定书是终审：推演按它照写，结算也以它为准；检定官降为兜底与公开理由。
    """
    if _RESULT_FALSE in report:
        achieved = False
    elif _RESULT_TRUE in report:
        achieved = True
    else:
        return None, None
    reason = next(
        (line[len("关键：") :].strip() for line in report.splitlines() if line.startswith("关键：")),
        None,
    )
    return achieved, reason


async def arbitrate_battle(
    *,
    context: dict,
    comparison_report: str,
    challenge_id: UUID,
) -> str:
    """把逐对裁定收束为战场裁定书；失败时退回逐对裁定文本。

    结构化输出偶尔不调用工具返回 None，重试一次；仍为空才退回逐对裁定。
    """
    payload = {**context, "comparison_report": comparison_report}
    try:
        ruling = await ainvoke_with_reliability(
            build_battle_ruling_chain(),
            payload,
            operation=NODE_ID,
            trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
        )
        if ruling is None:
            ruling = await ainvoke_with_reliability(
                build_battle_ruling_chain(),
                payload,
                operation=NODE_ID,
                trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
            )
    except Exception:  # noqa: BLE001 - 收束失败退回逐对裁定，挑战仍可继续
        logger.warning("battle_ruling_failed challenge=%s", challenge_id)
        return comparison_report
    if ruling is None:
        logger.warning("battle_ruling_empty challenge=%s", challenge_id)
        return comparison_report
    return render_battle_ruling(ruling)
