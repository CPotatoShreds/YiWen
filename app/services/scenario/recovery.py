"""启动自愈：清理实例崩溃/重启遗留的僵尸挑战。

进程重启时 create_task 的裁决/推演/转写任务随之消失，挑战会永久停在
preparing/resolving。启动扫描处理它们，同时复位在途标志。阈值判断保证多实例
滚动重启时不会误杀其他实例正在推演的新挑战。

resolving 的二分：
- deduction_json 为空：推演骨架未完成，无从续跑 → 标 failed（用户侧可见并可重开）；
- deduction_json 非空：骨架 checkpoint 已落，转写输入完备 → re-dispatch narration
  （narration_done 已置时由站内直接结算，重入安全）。
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app.core.logger import get_logger
from app.core.tasks import dispatch
from app.db.base import async_session_factory
from app.models.scenario_domain import ScenarioChallengeRun

logger = get_logger("scenario_recovery")

_STALE_AFTER = timedelta(minutes=30)


async def recover_stale_challenges() -> int:
    cutoff = datetime.now(UTC).replace(tzinfo=None) - _STALE_AFTER
    async with async_session_factory() as db:
        preparing = await db.execute(
            update(ScenarioChallengeRun)
            .where(
                ScenarioChallengeRun.status == "preparing",
                ScenarioChallengeRun.created_at < cutoff,
                ScenarioChallengeRun.adjudication_json.is_(None),
            )
            .values(status="failed", guess_in_flight=False, verify_in_flight=False)
        )
        resolving = await db.execute(
            update(ScenarioChallengeRun)
            .where(
                ScenarioChallengeRun.status == "resolving",
                ScenarioChallengeRun.created_at < cutoff,
                ScenarioChallengeRun.deduction_json.is_(None),
            )
            .values(status="failed", guess_in_flight=False, verify_in_flight=False)
        )
        resumable_ids = (
            await db.execute(
                select(ScenarioChallengeRun.id).where(
                    ScenarioChallengeRun.status == "resolving",
                    ScenarioChallengeRun.created_at < cutoff,
                    ScenarioChallengeRun.deduction_json.is_not(None),
                )
            )
        ).scalars().all()
        await db.commit()
    failed_count = (preparing.rowcount or 0) + (resolving.rowcount or 0)
    if failed_count:
        logger.warning(
            "启动自愈：清理僵尸挑战 %s 条（preparing 无裁决 / resolving 无推演骨架，超过 30 分钟）",
            failed_count,
        )
    for cid in resumable_ids:
        logger.warning("启动自愈：续跑已有推演骨架的挑战 %s（转写站）", cid)
        await dispatch("scenario_narration", cid)
    return failed_count
