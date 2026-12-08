"""小天下集卷、公开刻印与单次挑战域。"""
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import Uuid

from app.db.base import Base


class ScenarioState:
    DRAFT = "draft"
    PUBLISHED = "published"
    DELETED = "deleted"


class RosterState:
    DRAFT = "draft"
    PUBLISHED = "published"
    DELETED = "deleted"


class Scenario(Base):
    __tablename__ = "scenarios"
    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    level_number: Mapped[int | None] = mapped_column(Integer, index=True)  # NULL 为卷，0 为待排序草稿，正数为关序
    ability_revision: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), index=True)
    name: Mapped[str] = mapped_column(String(30))
    slug: Mapped[str] = mapped_column(String(80))
    normalized_name: Mapped[str] = mapped_column(String(30))
    subtitle: Mapped[str] = mapped_column(String(60))
    introduction: Mapped[str] = mapped_column(String(120))
    background: Mapped[str] = mapped_column(Text)
    rules: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    victory_condition: Mapped[str] = mapped_column(String(300))
    judgement_rules: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    status: Mapped[str] = mapped_column(String(16), default=ScenarioState.DRAFT, index=True)
    published_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("uq_scenarios_name", "normalized_name", unique=True, postgresql_where=text("deleted_at IS NULL"), sqlite_where=text("deleted_at IS NULL")),
        Index("uq_scenarios_slug", "slug", unique=True),
        Index("uq_level_order", "level_number", unique=True,
              postgresql_where=text("level_number > 0"), sqlite_where=text("level_number > 0")),
    )


class ScenarioRoster(Base):
    __tablename__ = "scenario_rosters"
    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    scenario_id: Mapped[UUID] = mapped_column(ForeignKey("scenarios.id", ondelete="RESTRICT"), index=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), index=True)
    name: Mapped[str] = mapped_column(String(30))
    state: Mapped[str] = mapped_column(String(16), default=RosterState.DRAFT, index=True)
    character_id: Mapped[UUID | None] = mapped_column(ForeignKey("characters.id", ondelete="SET NULL"), nullable=True, index=True)
    character_name: Mapped[str] = mapped_column(String(30))
    character_bio: Mapped[str] = mapped_column(String(500), default="", server_default="")
    guidance: Mapped[str] = mapped_column(String(1000), default="", server_default="")
    challenge_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    completed_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    first_victory_avg_challenges: Mapped[float | None] = mapped_column(Float, nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    current_revision_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True, index=True)


class ScenarioRosterRevision(Base):
    __tablename__ = "scenario_roster_revisions"
    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    roster_id: Mapped[UUID] = mapped_column(ForeignKey("scenario_rosters.id", ondelete="CASCADE"), index=True)
    revision_number: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String(16), default=RosterState.DRAFT, index=True)
    character_name: Mapped[str] = mapped_column(String(30))
    character_bio: Mapped[str] = mapped_column(String(500), default="", server_default="")
    guidance: Mapped[str] = mapped_column(String(1000), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    __table_args__ = (UniqueConstraint("roster_id", "revision_number", name="uq_scenario_roster_revision_number"),)


class ScenarioRosterAbility(Base):
    __tablename__ = "scenario_roster_abilities"
    roster_id: Mapped[UUID] = mapped_column(ForeignKey("scenario_rosters.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    effect: Mapped[str] = mapped_column(Text)
    detail: Mapped[str] = mapped_column(Text, default="", server_default="")


class ScenarioRosterRevisionAbility(Base):
    __tablename__ = "scenario_roster_revision_abilities"
    revision_id: Mapped[UUID] = mapped_column(ForeignKey("scenario_roster_revisions.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    effect: Mapped[str] = mapped_column(Text)
    detail: Mapped[str] = mapped_column(Text, default="", server_default="")


class ScenarioChallengeRun(Base):
    __tablename__ = "scenario_challenge_runs"
    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    roster_id: Mapped[UUID] = mapped_column(ForeignKey("scenario_rosters.id", ondelete="RESTRICT"), index=True)
    challenger_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), index=True)
    # 试炼局：发起人就是刻印作者。只表示「不计入公开统计」，不参与任何可见性判断。
    is_trial: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", index=True)
    scenario_snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    roster_snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    challenger_snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    # 内部序号：正式局等于 attempts 递增结果，试炼局恒 1。只用于并发去重，
    # 不对外下发、不进 UI（见 migration 里的 partial unique index）。
    challenge_number: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    guess_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    won: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    messages: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    guesses: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    guess_in_flight: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    verify_in_flight: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    text_unlocked: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    guess_granted: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    derived: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    deduction_text: Mapped[str | None] = mapped_column(Text, nullable=True)  # 全局推演正文；终局保留审计
    # 新裁决链路：prepare 落预推演分支问题与 Jev/Liquid 答案；推演站落骨架与 outcome。
    # 两列都不进 derived，避免 challenge_detail 整体返回时泄露问题/答案/机制。
    adjudication_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    deduction_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    __table_args__ = (
        Index("ix_scenario_challenge_runs_roster_challenger_created", "roster_id", "challenger_id", text("created_at DESC")),
        Index("ix_scenario_challenge_runs_roster_created", "roster_id", text("created_at DESC")),
        # 正式局内 (roster, challenger, 内部序号) 唯一：并发创建时同一 attempts 只能落一条。
        # 试炼局序号恒 1，必须排除在外，否则作者连打多局会撞约束。
        Index(
            "uq_scenario_challenge_runs_number",
            "roster_id",
            "challenger_id",
            "challenge_number",
            unique=True,
            postgresql_where=text("is_trial = false"),
            sqlite_where=text("is_trial = false"),
        ),
    )


class ScenarioRosterProgress(Base):
    __tablename__ = "scenario_roster_progress"
    roster_id: Mapped[UUID] = mapped_column(ForeignKey("scenario_rosters.id", ondelete="CASCADE"), primary_key=True)
    challenger_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    first_victory_challenges: Mapped[int | None] = mapped_column(Integer, nullable=True)
    synced_revision: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    operations: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    inquiry_job: Mapped[dict | None] = mapped_column(JSON)
    guess_history: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    cracked_cards: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    guess_rounds: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    guess_credits: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
