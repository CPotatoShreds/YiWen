"""独立关卡。关卡与唯一官方对手共用 UUID，官方对手没有玩家所有者。"""
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.scenario_domain import _challenge_history_out, _scenario_snapshot, start_challenge
from app.core.config import settings
from app.core.ratelimit import limiter
from app.core.security import get_current_admin, get_current_user
from app.core.tasks import dispatch
from app.db.base import get_db
from app.models.scenario_domain import Scenario, ScenarioChallengeRun, ScenarioRoster, ScenarioRosterAbility, ScenarioRosterProgress
from app.models.user import User
from app.schemas.creator import AbilityCreate
from app.schemas.scenario_domain import ChallengeIn, ChallengeOut, ScenarioIn
from app.services.scenario import inquiries
from app.services.scenario.flows import now

router = APIRouter(tags=["levels"])
DB = Annotated[AsyncSession, Depends(get_db)]
Player = Annotated[User, Depends(get_current_user)]
Admin = Annotated[User, Depends(get_current_admin)]


class LevelIn(ScenarioIn):
    model_config = ConfigDict(str_strip_whitespace=True)
    subtitle: str = Field(default="", max_length=60)
    introduction: str = Field(default="", max_length=120)
    judgement_rules: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(default_factory=list, max_length=20)
    character_name: str = Field(min_length=1, max_length=30)
    character_bio: str = Field(default="", max_length=500)
    guidance: str = Field(default="", max_length=1000)
    abilities: list[AbilityCreate] = Field(min_length=1, max_length=4)


class Inquiry(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    kind: Literal["guess", "verify", "refresh"]
    text: str = ""


async def get_level(db, level_id, *, player=None, lock=False):
    level = await db.get(Scenario, level_id, with_for_update=lock)
    if not level or level.level_number is None or (player and level.status != "published"):
        raise HTTPException(404, "关卡不存在")
    if player and level.level_number > 1:
        previous = await db.scalar(select(Scenario.id).where(Scenario.level_number == level.level_number - 1))
        progress = await db.get(ScenarioRosterProgress, (previous, player.id))
        if not progress or not progress.first_victory_challenges:
            raise HTTPException(403, "请先通过上一关")
    return level


def summary(level):
    return dict(id=level.id, number=level.level_number, name=level.name, subtitle=level.subtitle,
                introduction=level.introduction, status=level.status)


@router.get("/admin/levels")
async def admin_list(db: DB, _: Admin):
    rows = await db.scalars(select(Scenario).where(Scenario.level_number.is_not(None))
                            .order_by(Scenario.level_number, Scenario.created_at))
    return [summary(row) for row in rows]


@router.get("/admin/levels/{level_id}")
async def admin_detail(level_id: UUID, db: DB, _: Admin):
    level = await get_level(db, level_id)
    foe = await db.get(ScenarioRoster, level_id)
    return {**_scenario_snapshot(level), **summary(level), "character_name": foe.character_name,
            "character_bio": foe.character_bio, "guidance": foe.guidance,
            "abilities": await inquiries.abilities(db, level_id)}


async def save(db, level, foe, body):
    for key in ScenarioIn.model_fields:
        setattr(level, key, getattr(body, key))
    foe.name = foe.character_name = body.character_name
    foe.character_bio = body.character_bio
    foe.guidance = body.guidance
    arts = [art.model_dump() for art in body.abilities]
    if await inquiries.abilities(db, level.id) != arts:
        await db.execute(delete(ScenarioRosterAbility).where(ScenarioRosterAbility.roster_id == level.id))
        db.add_all(ScenarioRosterAbility(roster_id=level.id, position=i, **art) for i, art in enumerate(arts, 1))
        if level.status == "published":
            level.ability_revision += 1
            rows = await db.scalars(select(ScenarioRosterProgress).where(
                ScenarioRosterProgress.roster_id == level.id).with_for_update())
            for p in rows:
                p.cracked_cards = inquiries.aligned(p.cracked_cards, arts)
                p.guess_rounds = [{**r, "comments": [c for c in r["comments"] if c["index"] <= len(arts)]}
                                  for r in p.guess_rounds]
                if inquiries.active(p.inquiry_job):
                    p.inquiry_job = {"error": "奇术已更新，请重新询问。"}
    await db.commit()
    return summary(level)


@router.post("/admin/levels", status_code=201)
async def create(body: LevelIn, db: DB, admin: Admin):
    key = uuid4()
    level = Scenario(id=key, level_number=0, created_by=admin.id, slug=f"level-{key.hex}",
                     normalized_name=f"level:{key.hex[:24]}", name=body.name, subtitle=body.subtitle,
                     introduction=body.introduction, background=body.background, victory_condition=body.victory_condition)
    db.add(level)
    await db.flush()
    foe = ScenarioRoster(id=key, scenario_id=key, owner_id=None, name=body.character_name, character_name=body.character_name)
    db.add(foe)
    await db.flush()
    return await save(db, level, foe, body)


@router.put("/admin/levels/{level_id}")
async def update_level(level_id: UUID, body: LevelIn, db: DB, _: Admin):
    level = await get_level(db, level_id, lock=True)
    return await save(db, level, await db.get(ScenarioRoster, level_id), body)


@router.post("/admin/levels/{level_id}/publish")
async def publish(level_id: UUID, db: DB, _: Admin):
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(text("SELECT pg_advisory_xact_lock(48116093)"))
    level = await get_level(db, level_id, lock=True)
    if level.status == "published":
        return summary(level)
    level.level_number = 1 + (await db.scalar(select(func.max(Scenario.level_number))) or 0)
    foe = await db.get(ScenarioRoster, level_id)
    level.status = foe.state = "published"
    level.published_at = foe.published_at = now()
    await db.commit()
    return summary(level)


@router.get("/levels")
async def levels(db: DB, user: Player):
    rows = await db.scalars(select(Scenario).where(Scenario.level_number > 0, Scenario.status == "published")
                            .order_by(Scenario.level_number))
    passed = set(await db.scalars(select(ScenarioRosterProgress.roster_id).where(
        ScenarioRosterProgress.challenger_id == user.id, ScenarioRosterProgress.first_victory_challenges.is_not(None))))
    result = []
    available = True
    for row in rows:
        result.append(dict(**summary(row), passed=row.id in passed, available=available))
        available = row.id in passed
    return result


@router.get("/levels/{level_id}")
async def detail(level_id: UUID, db: DB, user: Player):
    level = await get_level(db, level_id, player=user)
    foe = await db.get(ScenarioRoster, level_id)
    progress = await db.get(ScenarioRosterProgress, (level_id, user.id))
    arts = await inquiries.abilities(db, level_id)
    runs = await db.scalars(select(ScenarioChallengeRun).where(
        ScenarioChallengeRun.roster_id == level_id, ScenarioChallengeRun.challenger_id == user.id
    ).order_by(ScenarioChallengeRun.created_at.desc()))
    return dict(**summary(level), scenario=_scenario_snapshot(level),
                roster=dict(character_name=foe.character_name, character_bio=foe.character_bio,
                            ability_count=len(arts), challenger_win_rate=None),
                passed=bool(progress and progress.first_victory_challenges),
                my_progress=inquiries.panel(progress, arts, level.ability_revision),
                my_challenges=[await _challenge_history_out(db, run) for run in runs])


@router.post("/levels/{level_id}/challenges", response_model=ChallengeOut, status_code=201)
@limiter.limit(settings.RATELIMIT_CHALLENGE)
async def challenge(level_id: UUID, request: Request, body: ChallengeIn, db: DB, user: Player):
    await get_level(db, level_id, player=user, lock=True)
    if body.request_id is None or body.strategy is None:
        raise HTTPException(422, "请提交策略和请求标识，策略可以留空")
    return await start_challenge(level_id, body, user, db)


@router.post("/levels/{level_id}/inquiries", status_code=202)
async def inquire(level_id: UUID, body: Inquiry, db: DB, user: Player):
    level = await get_level(db, level_id, player=user, lock=True)
    key = (level_id, user.id)
    p = await db.get(ScenarioRosterProgress, key, with_for_update=True)
    if not p or inquiries.active(p.inquiry_job):
        raise HTTPException(409, "请先完成推演或等待当前询问结束")
    if body.kind != "refresh":
        cards = inquiries.aligned(p.cracked_cards, await inquiries.abilities(db, level_id))
        if all(card["cracked"] for card in cards):
            raise HTTPException(409, "当前奇术已全部看破")
    if body.kind == "guess" and (not body.text or p.guess_credits < 1):
        raise HTTPException(400, "请填写猜测并确认剩余次数")
    if body.kind == "verify" and not p.guess_rounds:
        raise HTTPException(400, "请先道出猜测")
    if body.kind == "refresh" and (not p.operations or p.synced_revision == level.ability_revision):
        raise HTTPException(409, "当前无需刷新")
    count = len(p.operations) if body.kind == "refresh" else 1
    p.inquiry_job = inquiries.new_job(body.kind, body.text, level.ability_revision, count)
    token = p.inquiry_job["token"]
    await db.commit()
    try:
        await dispatch("level_inquiry", *key, token)
    except Exception:
        await inquiries.fail_job(key, token)
        raise
    return {"status": "accepted"}
