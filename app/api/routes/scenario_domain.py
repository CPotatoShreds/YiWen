"""小天下集卷、公开刻印与历史摘要 API。"""
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import audit
from app.core.security import get_current_admin, get_current_user
from app.db.base import get_db
from app.models.ability import Ability
from app.models.character import Character, CharacterAbility
from app.models.scenario_domain import (
    RosterState,
    Scenario,
    ScenarioChallengeRun,
    ScenarioRoster,
    ScenarioRosterAbility,
    ScenarioRosterProgress,
    ScenarioRosterRevision,
    ScenarioRosterRevisionAbility,
    ScenarioState,
)
from app.models.user import User
from app.schemas.scenario_domain import (
    InquiryJobOut,
    PublicRosterOut,
    PublicScenarioOut,
    RosterIn,
    RosterOut,
    ScenarioChallengeHistoryOut,
    ScenarioIn,
    ScenarioOut,
    ScenarioRosterDetailOut,
    ScenarioRosterProgressOut,
)
from app.services.accounts import now as _now
from app.services.scenario.normalization import normalize_title, slugify_title
from app.services.scenario.views import (
    guess_cards as _guess_cards,
)
from app.services.scenario.views import (
    public_cards as _public_cards,
)
from app.services.scenario.views import (
    public_guess_rounds as _public_guess_rounds,
)

async def require_volumes(current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    if not await db.scalar(select(func.volumes_unlocked(current.id))):
        raise HTTPException(403, "请先通过入世集前三篇")


archive_router = APIRouter()
creator_router = APIRouter(prefix="/creator/scenarios", tags=["creator-scenario-rosters"], dependencies=[Depends(require_volumes)])
admin_router = APIRouter(prefix="/admin/scenarios", tags=["admin-scenarios"])
public_router = APIRouter(prefix="/scenarios", tags=["scenarios"], dependencies=[Depends(require_volumes)])


async def _scenario_by_ref(db: AsyncSession, scenario_ref: str) -> Scenario | None:
    try:
        scenario_id = UUID(scenario_ref)
    except ValueError:
        scenario = await db.scalar(select(Scenario).where(Scenario.slug == scenario_ref))
        if scenario is not None:
            return scenario
        normalized_slug = slugify_title(scenario_ref)
        return await db.scalar(select(Scenario).where(Scenario.slug == normalized_slug))
    return await db.get(Scenario, scenario_id)


async def _unique_scenario_slug(db: AsyncSession, name: str, scenario_id: UUID) -> str:
    base = slugify_title(name) or f"scenario-{scenario_id.hex[:8]}"
    if await db.scalar(select(Scenario.id).where(Scenario.slug == base, Scenario.id != scenario_id)) is None:
        return base
    return f"{base[:71].rstrip('-')}-{scenario_id.hex[:8]}"


async def _character_snapshot(db: AsyncSession, character_id: UUID, owner_id: int) -> tuple[str, str, list[dict]]:
    character = await db.get(Character, character_id)
    if character is None or character.owner_id != owner_id:
        raise HTTPException(404, "奇人不存在")
    links = list((await db.scalars(select(CharacterAbility).where(CharacterAbility.character_id == character.id).order_by(CharacterAbility.position))).all())
    if not 1 <= len(links) <= 4:
        raise HTTPException(400, "奇人必须装配 1-4 门奇术")
    abilities = []
    for link in links:
        ability = await db.get(Ability, link.ability_id)
        if ability is None or ability.owner_id != owner_id or not ability.name.strip() or not ability.effect.strip():
            raise HTTPException(400, "奇人装配的奇术内容不完整")
        abilities.append({"name": ability.name, "effect": ability.effect, "detail": ability.detail or ""})
    return character.name, character.bio or "", abilities


async def _roster_out(db: AsyncSession, roster: ScenarioRoster) -> RosterOut:
    owner = await db.get(User, roster.owner_id)
    revision = await db.get(ScenarioRosterRevision, roster.current_revision_id) if roster.current_revision_id else None
    if revision:
        ability_count = await db.scalar(select(func.count()).select_from(ScenarioRosterRevisionAbility).where(ScenarioRosterRevisionAbility.revision_id == revision.id)) or 0
    else:
        ability_count = await db.scalar(select(func.count()).select_from(ScenarioRosterAbility).where(ScenarioRosterAbility.roster_id == roster.id)) or 0
    character_name = revision.character_name if revision else roster.character_name
    character_bio = revision.character_bio if revision else roster.character_bio
    guidance = revision.guidance if revision else roster.guidance
    public_runs = ScenarioChallengeRun.roster_id == roster.id, ScenarioChallengeRun.is_trial.is_(False)
    wins = await db.scalar(select(func.count()).select_from(ScenarioChallengeRun).where(*public_runs, ScenarioChallengeRun.won.is_(True))) or 0
    done = await db.scalar(select(func.count()).select_from(ScenarioChallengeRun).where(*public_runs, ScenarioChallengeRun.won.is_not(None))) or 0
    return RosterOut(
        id=roster.id,
        scenario_id=roster.scenario_id,
        owner_id=roster.owner_id,
        owner_name=("已注销" if owner.deleted_at else owner.username) if owner else "已离席",
        name=roster.name,
        character_name=character_name,
        character_bio=character_bio,
        guidance=guidance,
        ability_count=ability_count,
        challenge_count=roster.challenge_count,
        challenger_win_rate=(wins / done if done else None),
        first_victory_avg_challenges=roster.first_victory_avg_challenges,
        state=roster.state,
        published_at=roster.published_at,
    )


async def _make_roster_revision(db: AsyncSession, roster: ScenarioRoster, abilities: list[dict], state: str) -> ScenarioRosterRevision:
    number = (await db.scalar(select(func.max(ScenarioRosterRevision.revision_number)).where(ScenarioRosterRevision.roster_id == roster.id)) or 0) + 1
    revision = ScenarioRosterRevision(
        roster_id=roster.id,
        revision_number=number,
        state=state,
        character_name=roster.character_name,
        character_bio=roster.character_bio,
        guidance=roster.guidance,
    )
    db.add(revision)
    await db.flush()
    db.add_all([ScenarioRosterRevisionAbility(revision_id=revision.id, position=i + 1, **ability) for i, ability in enumerate(abilities)])
    roster.current_revision_id = revision.id if state == RosterState.PUBLISHED else roster.current_revision_id
    return revision


async def _roster_abilities(db: AsyncSession, roster: ScenarioRoster) -> list:
    if roster.current_revision_id:
        return list((await db.execute(select(ScenarioRosterRevisionAbility).where(ScenarioRosterRevisionAbility.revision_id == roster.current_revision_id).order_by(ScenarioRosterRevisionAbility.position))).scalars())
    return list((await db.execute(select(ScenarioRosterAbility).where(ScenarioRosterAbility.roster_id == roster.id).order_by(ScenarioRosterAbility.position))).scalars())


@archive_router.get("/auth/me/records")
async def my_records(current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    query = select(ScenarioChallengeRun).where(
        ScenarioChallengeRun.challenger_id == current.id,
        ScenarioChallengeRun.scenario_snapshot["level_number"].as_integer().is_(None),
    ).order_by(desc(ScenarioChallengeRun.created_at))
    return {"my_challenges": [await _challenge_history_out(db, row) for row in (await db.scalars(query)).all()]}


async def _challenge_history_out(db: AsyncSession, challenge: ScenarioChallengeRun) -> ScenarioChallengeHistoryOut:
    snapshot = challenge.challenger_snapshot or {}
    strategy = next((item.get("text", "") for item in challenge.messages or [] if isinstance(item, dict) and item.get("role") == "challenger"), "")
    derived = challenge.derived or {}
    states = derived.get("narration_status") or {}
    failed = any(value == "unavailable" for value in states.values())
    retryable = challenge.status == "failed" or (
        challenge.status in ("won", "lost") and failed
    )
    return ScenarioChallengeHistoryOut(
        id=challenge.id,
        status=challenge.status,
        is_trial=challenge.is_trial,
        won=challenge.won,
        guess_attempts=challenge.guess_attempts,
        created_at=challenge.created_at,
        finished_at=challenge.finished_at,
        challenger_character_name=snapshot.get("character_name"),
        challenger_character_id=snapshot.get("character_id"),
        strategy=strategy,
        retryable=retryable,
        failure_reason=derived.get("failure_reason"),
    )


@admin_router.get("", response_model=list[ScenarioOut])
async def admin_list_scenarios(_: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)], state: str | None = Query(None, alias="status")):
    query = select(Scenario).where(Scenario.level_number.is_(None)).order_by(Scenario.created_at.desc())
    if state:
        query = query.where(Scenario.status == state)
    return list((await db.execute(query)).scalars())


@admin_router.post("", response_model=ScenarioOut, status_code=201)
async def admin_create_scenario(body: ScenarioIn, admin: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario_id = uuid4()
    scenario = Scenario(
        id=scenario_id,
        created_by=admin.id,
        name=body.name.strip(),
        slug=await _unique_scenario_slug(db, body.name, scenario_id),
        normalized_name=normalize_title(body.name),
        subtitle=body.subtitle.strip(),
        introduction=body.introduction.strip(),
        background=body.background.strip(),
        rules=[rule.strip() for rule in body.rules],
        victory_condition=body.victory_condition.strip(),
        judgement_rules=[rule.strip() for rule in body.judgement_rules],
    )
    db.add(scenario)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "卷名字已存在")
    await audit(db, admin.id, "scenario.create", target_type="scenario", target_id=scenario.id, detail={"name": scenario.name})
    await db.commit()
    await db.refresh(scenario)
    return scenario


@admin_router.get("/{scenario_id}", response_model=ScenarioOut)
async def admin_get_scenario(scenario_id: UUID, _: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await db.get(Scenario, scenario_id)
    if scenario is None or scenario.level_number is not None:
        raise HTTPException(404, "卷不存在")
    return scenario


@admin_router.put("/{scenario_id}", response_model=ScenarioOut)
async def admin_update_scenario(scenario_id: UUID, body: ScenarioIn, admin: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await db.get(Scenario, scenario_id)
    if scenario is None or scenario.level_number is not None:
        raise HTTPException(404, "卷不存在")
    if scenario.status != ScenarioState.DRAFT:
        raise HTTPException(409, "已发布卷不可编辑")
    scenario.name = body.name.strip()
    scenario.slug = await _unique_scenario_slug(db, body.name, scenario.id)
    scenario.normalized_name = normalize_title(body.name)
    scenario.subtitle = body.subtitle.strip()
    scenario.introduction = body.introduction.strip()
    scenario.background = body.background.strip()
    scenario.rules = [rule.strip() for rule in body.rules]
    scenario.victory_condition = body.victory_condition.strip()
    scenario.judgement_rules = [rule.strip() for rule in body.judgement_rules]
    await audit(db, admin.id, "scenario.update", target_type="scenario", target_id=scenario.id, detail={"name": scenario.name})
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "卷名字已存在")
    await db.refresh(scenario)
    return scenario


@admin_router.post("/{scenario_id}/publish", response_model=ScenarioOut)
async def admin_publish_scenario(scenario_id: UUID, admin: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await db.get(Scenario, scenario_id)
    if scenario is None or scenario.level_number is not None:
        raise HTTPException(404, "卷不存在")
    scenario.status, scenario.published_at = ScenarioState.PUBLISHED, _now()
    await audit(db, admin.id, "scenario.publish", target_type="scenario", target_id=scenario.id, detail={"name": scenario.name})
    await db.commit()
    await db.refresh(scenario)
    return scenario


@admin_router.post("/{scenario_id}/delete", response_model=ScenarioOut)
async def admin_delete_scenario(scenario_id: UUID, admin: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await db.get(Scenario, scenario_id)
    if scenario is None or scenario.level_number is not None:
        raise HTTPException(404, "卷不存在")
    scenario.status, scenario.deleted_at = ScenarioState.DELETED, _now()
    await audit(db, admin.id, "scenario.delete", target_type="scenario", target_id=scenario.id, detail={"name": scenario.name})
    await db.commit()
    await db.refresh(scenario)
    return scenario


@admin_router.get("/{scenario_id}/rosters", response_model=list[RosterOut])
async def admin_rosters(scenario_id: UUID, _: Annotated[User, Depends(get_current_admin)], db: Annotated[AsyncSession, Depends(get_db)]):
    rows = (await db.execute(select(ScenarioRoster).where(ScenarioRoster.scenario_id == scenario_id, ScenarioRoster.owner_id.is_not(None)).order_by(ScenarioRoster.created_at))).scalars().all()
    return [await _roster_out(db, row) for row in rows]


@creator_router.get("/{scenario_id}/rosters", response_model=list[RosterOut])
async def creator_rosters(scenario_id: UUID, current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    rows = (await db.execute(select(ScenarioRoster).where(ScenarioRoster.scenario_id == scenario_id, ScenarioRoster.owner_id == current.id, ScenarioRoster.deleted_at.is_(None)))).scalars().all()
    return [await _roster_out(db, row) for row in rows]


@creator_router.post("/{scenario_id}/rosters", response_model=RosterOut, status_code=201)
async def creator_create_roster(scenario_id: UUID, body: RosterIn, current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await db.get(Scenario, scenario_id)
    if scenario is None or scenario.level_number is not None or scenario.status != ScenarioState.PUBLISHED or scenario.deleted_at is not None:
        raise HTTPException(404, "小天下集卷不存在")
    name, bio, abilities = await _character_snapshot(db, body.character_id, current.id)
    roster = ScenarioRoster(
        scenario_id=scenario_id,
        owner_id=current.id,
        character_id=body.character_id,
        name=name,
        character_name=name,
        character_bio=bio,
        guidance=body.guidance,
        state=RosterState.PUBLISHED,
        published_at=_now(),
    )
    db.add(roster)
    await db.flush()
    db.add_all([ScenarioRosterAbility(roster_id=roster.id, position=i + 1, **ability) for i, ability in enumerate(abilities)])
    await db.flush()
    await _make_roster_revision(db, roster, abilities, RosterState.PUBLISHED)
    await db.commit()
    await db.refresh(roster)
    return await _roster_out(db, roster)


@creator_router.get("/rosters/{roster_id}", response_model=RosterOut)
async def creator_get_roster(roster_id: UUID, current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    roster = await db.get(ScenarioRoster, roster_id)
    if roster is None or roster.owner_id != current.id:
        raise HTTPException(404, "刻印不存在")
    return await _roster_out(db, roster)



@creator_router.post("/rosters/{roster_id}/copy", response_model=RosterOut, status_code=201)
async def creator_copy_roster(roster_id: UUID, current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    source = await db.get(ScenarioRoster, roster_id)
    if source is None or source.owner_id != current.id:
        raise HTTPException(404, "刻印不存在")
    roster = ScenarioRoster(
        scenario_id=source.scenario_id,
        owner_id=current.id,
        character_id=source.character_id,
        name=f"{source.name} 副本",
        character_name=source.character_name,
        character_bio=source.character_bio,
        guidance=source.guidance,
        state=RosterState.PUBLISHED,
        published_at=_now(),
    )
    db.add(roster)
    await db.flush()
    abilities = (await db.execute(select(ScenarioRosterAbility).where(ScenarioRosterAbility.roster_id == source.id).order_by(ScenarioRosterAbility.position))).scalars().all()
    snapshots = [{"name": a.name, "effect": a.effect, "detail": a.detail} for a in abilities]
    db.add_all([ScenarioRosterAbility(roster_id=roster.id, position=a.position, name=a.name, effect=a.effect, detail=a.detail) for a in abilities])
    await db.flush()
    await _make_roster_revision(db, roster, snapshots, RosterState.PUBLISHED)
    await db.commit()
    await db.refresh(roster)
    return await _roster_out(db, roster)


@creator_router.post("/rosters/{roster_id}/delete", status_code=204)
async def creator_delete_roster(roster_id: UUID, current: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]):
    roster = await db.get(ScenarioRoster, roster_id)
    if roster is None or roster.owner_id != current.id:
        raise HTTPException(404, "刻印不存在")
    roster.state, roster.deleted_at = RosterState.DELETED, _now()
    await db.commit()




def _published(scenario: Scenario | None, roster: ScenarioRoster | None = None) -> bool:
    return bool(scenario and scenario.status == ScenarioState.PUBLISHED and scenario.deleted_at is None
                and (roster is None or (roster.scenario_id == scenario.id and roster.state == RosterState.PUBLISHED
                                        and roster.deleted_at is None)))


@public_router.get("", response_model=list[PublicScenarioOut])
async def public_scenarios(db: Annotated[AsyncSession, Depends(get_db)]):
    return list((await db.execute(select(Scenario).where(Scenario.level_number.is_(None), Scenario.status == ScenarioState.PUBLISHED, Scenario.deleted_at.is_(None)).order_by(Scenario.published_at.desc()))).scalars())


@public_router.get("/{scenario_ref}/rosters/{roster_id}", response_model=ScenarioRosterDetailOut)
async def public_roster_detail(
    scenario_ref: str,
    roster_id: UUID,
    response: Response,
    current: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    scenario = await _scenario_by_ref(db, scenario_ref)
    roster = await db.get(ScenarioRoster, roster_id)
    if not _published(scenario) or scenario.level_number is not None:
        raise HTTPException(404, "小天下集卷不存在")
    if roster is None or roster.owner_id is None or not _published(scenario, roster):
        raise HTTPException(404, "刻印不存在")

    response.headers["Cache-Control"] = "private, no-store"
    my_query = select(ScenarioChallengeRun).where(ScenarioChallengeRun.roster_id == roster.id, ScenarioChallengeRun.challenger_id == current.id).order_by(desc(ScenarioChallengeRun.created_at), desc(ScenarioChallengeRun.id)).limit(100)
    my_rows = list((await db.execute(my_query)).scalars())
    my_history = [await _challenge_history_out(db, row) for row in my_rows]

    owner_view = roster.owner_id == current.id
    # 先读任务，再读进度。若两次查询之间结算，客户端最多多轮询一次。
    active = None
    if not owner_view:
        active = await db.scalar(my_query.where(
            ScenarioChallengeRun.is_trial.is_(False),
            ScenarioChallengeRun.guess_in_flight | ScenarioChallengeRun.verify_in_flight,
        ).limit(1))
    progress = await db.get(ScenarioRosterProgress, {"roster_id": roster.id, "challenger_id": current.id})
    progress_out = None
    if owner_view:
        # 作者看自己的刻印：这套奇术是他自己写的，卡面恒为已知。这里不写 progress，
        # 免得"自看"把别人的看破进度或统计口径搅在一起。
        ability_dicts = [{"name": a.name, "effect": a.effect, "detail": a.detail} for a in await _roster_abilities(db, roster)]
        progress_out = ScenarioRosterProgressOut(
            roster_id=roster.id,
            challenger_id=current.id,
            attempts=progress.attempts if progress else 0,
            first_victory_challenges=progress.first_victory_challenges if progress else None,
            cracked_cards=_public_cards(_guess_cards(progress, ability_dicts, owner_view=True)),
            guess_count=len(progress.guess_history or []) if progress else 0,
            guess_credits=progress.guess_credits if progress else 0,
            guess_rounds=_public_guess_rounds(progress.guess_rounds if progress else []),
            updated_at=progress.updated_at if progress else None,
        )
    elif progress is not None:
        progress_out = ScenarioRosterProgressOut(
            job=InquiryJobOut(kind="verify" if active.verify_in_flight else "guess", challenge_id=active.id) if active else None,
            roster_id=progress.roster_id,
            challenger_id=progress.challenger_id,
            attempts=progress.attempts,
            first_victory_challenges=progress.first_victory_challenges,
            cracked_cards=_public_cards(progress.cracked_cards),
            guess_count=len(progress.guess_history or []),
            guess_credits=progress.guess_credits,
            guess_rounds=_public_guess_rounds(progress.guess_rounds),
            updated_at=progress.updated_at,
        )
    return ScenarioRosterDetailOut(
        scenario=PublicScenarioOut.model_validate(scenario),
        roster=await _roster_out(db, roster),
        viewer_role="owner" if owner_view else "challenger",
        my_progress=progress_out,
        my_challenges=my_history,
    )


@public_router.get("/{scenario_ref}", response_model=PublicScenarioOut)
async def public_scenario(scenario_ref: str, db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await _scenario_by_ref(db, scenario_ref)
    if not _published(scenario) or scenario.level_number is not None:
        raise HTTPException(404, "小天下集卷不存在")
    return scenario


@public_router.get("/{scenario_ref}/rosters", response_model=list[PublicRosterOut])
async def public_rosters(scenario_ref: str, db: Annotated[AsyncSession, Depends(get_db)]):
    scenario = await _scenario_by_ref(db, scenario_ref)
    if not _published(scenario) or scenario.level_number is not None:
        raise HTTPException(404, "小天下集卷不存在")
    rows = (await db.execute(select(ScenarioRoster).where(ScenarioRoster.scenario_id == scenario.id, ScenarioRoster.owner_id.is_not(None), ScenarioRoster.state == RosterState.PUBLISHED, ScenarioRoster.deleted_at.is_(None)).order_by(ScenarioRoster.created_at))).scalars().all()
    return [await _roster_out(db, row) for row in rows]
