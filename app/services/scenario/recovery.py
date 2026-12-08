"""启动自愈：清理实例崩溃/重启遗留的僵尸挑战。

进程重启时 create_task 的裁决/推演/转写任务随之消失，挑战会永久停在
preparing/resolving。启动扫描处理它们，同时复位在途标志。阈值判断保证多实例
滚动重启时不会误杀其他实例正在推演的新挑战。

旧 preparing 对局恢复为待提交策略。resolving 有骨架时续写正文，
只有与策略绑定的裁定时续推骨架，缺少可用进度时标记失败。
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app.core.logger import get_logger
from app.core.tasks import dispatch
from app.db.base import async_session_factory
from app.models.scenario_domain import ScenarioChallengeRun
from app.services.scenario.flows import (
    DEDUCTION_JOB,
    NARRATION_JOB,
    NARRATION_SIDES,
    enqueue_scenario_job,
)

logger = get_logger("scenario_recovery")

_STALE_AFTER = timedelta(minutes=30)


async def recover_stale_challenges() -> int:
    cutoff = datetime.now(UTC).replace(tzinfo=None) - _STALE_AFTER
    legacy = ScenarioChallengeRun.derived["scenario_job"]["name"].as_string().is_(None)
    async with async_session_factory() as db:
        await db.execute(
            update(ScenarioChallengeRun)
            .where(
                ScenarioChallengeRun.status == "preparing",
            )
            .values(status="active")
        )
        resolving = await db.execute(
            update(ScenarioChallengeRun)
            .where(
                ScenarioChallengeRun.status == "resolving",
                ScenarioChallengeRun.created_at < cutoff,
                ScenarioChallengeRun.deduction_json.is_(None),
                ScenarioChallengeRun.adjudication_json["strategy"].as_string().is_(None),
                legacy,
            )
            .values(status="failed", guess_in_flight=False, verify_in_flight=False)
        )
        resumable_ids = (
            await db.execute(
                select(ScenarioChallengeRun.id).where(
                    ScenarioChallengeRun.status == "resolving",
                    ScenarioChallengeRun.created_at < cutoff,
                    ScenarioChallengeRun.deduction_json.is_not(None),
                    legacy,
                )
            )
        ).scalars().all()
        adjudicated_ids = (await db.scalars(select(ScenarioChallengeRun.id).where(
            ScenarioChallengeRun.status == "resolving",
            ScenarioChallengeRun.created_at < cutoff,
            ScenarioChallengeRun.deduction_json.is_(None),
            ScenarioChallengeRun.adjudication_json["strategy"].as_string().is_not(None),
            legacy,
        ))).all()
        await db.commit()
    failed_count = resolving.rowcount or 0
    if failed_count:
        logger.warning(
            "启动自愈：清理无裁定或推演骨架的僵尸挑战 %s 条（超过 30 分钟）",
            failed_count,
        )
    for cid in resumable_ids:
        logger.warning("启动自愈：续跑已有推演骨架的挑战 %s（转写站）", cid)
        await dispatch("scenario_narration", cid)
    for cid in adjudicated_ids:
        await dispatch("scenario_deduction", cid)
    return failed_count


async def recover_pending_scenario_jobs() -> None:
    """补发未领取的站点，或收回超过时限的领取记录。"""
    timestamp = datetime.now(UTC).replace(tzinfo=None)
    stale = (timestamp - _STALE_AFTER).isoformat()
    resend = (timestamp - timedelta(minutes=5)).isoformat()
    job = ScenarioChallengeRun.derived["scenario_job"]
    name = job["name"].as_string()
    claimed = job["claimed_at"].as_string()
    queued = job["queued_at"].as_string()
    async with async_session_factory() as db:
        rows = (await db.scalars(select(ScenarioChallengeRun).where(
            ScenarioChallengeRun.status == "resolving",
            name.in_((DEDUCTION_JOB, NARRATION_JOB)),
            (claimed < stale) | (claimed.is_(None) & (queued.is_(None) | (queued < resend))),
        ).with_for_update(skip_locked=True))).all()
        jobs = []
        for challenge in rows:
            name = challenge.derived["scenario_job"]["name"]
            challenge.derived = {
                **challenge.derived, "scenario_job": {"name": name, "queued_at": timestamp.isoformat()},
            }
            jobs.append((name, challenge.id))
        await db.commit()
    for name, challenge_id in jobs:
        await enqueue_scenario_job(name, challenge_id)


async def recover_narration_repairs() -> None:
    """重新派发待补写视角，回收进程中断后过期的领取记录。"""
    cutoff = (datetime.now(UTC).replace(tzinfo=None) - _STALE_AFTER).isoformat()
    for side in NARRATION_SIDES:
        async with async_session_factory() as db:
            status = ScenarioChallengeRun.derived["narration_status"][side].as_string()
            claimed_at = ScenarioChallengeRun.derived["narration_claims"][side].as_string()
            rows = (await db.scalars(select(ScenarioChallengeRun).where(
                ScenarioChallengeRun.status.in_(("won", "lost")),
                (status == "retrying") | ((status == "repairing") & (claimed_at < cutoff)),
            ).with_for_update(skip_locked=True))).all()
            for challenge in rows:
                derived = challenge.derived
                if derived["narration_status"][side] == "repairing":
                    claims = {key: value for key, value in derived["narration_claims"].items() if key != side}
                    challenge.derived = {
                        **derived, "narration_claims": claims,
                        "narration_status": {**derived["narration_status"], side: "retrying"},
                    }
            await db.commit()
        for challenge in rows:
            await dispatch("scenario_narration_retry", challenge.id, side)
