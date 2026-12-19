from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field


class ScenarioIn(BaseModel):
    name: str = Field(min_length=1, max_length=30)
    subtitle: str = Field(min_length=1, max_length=60)
    introduction: str = Field(min_length=1, max_length=120)
    background: str = Field(min_length=1, max_length=2000)
    rules: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(max_length=20)
    victory_condition: str = Field(min_length=1, max_length=300)
    judgement_rules: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(max_length=20)


class PublicScenarioOut(ScenarioIn):
    id: UUID
    slug: str
    status: str
    published_at: datetime | None = None
    created_at: datetime | None = None

    model_config = {"from_attributes": True}


class ScenarioOut(PublicScenarioOut):
    created_by: int


class RosterIn(BaseModel):
    character_id: UUID
    guidance: str = Field(default="", max_length=1000)


class PublicRosterOut(BaseModel):
    id: UUID
    scenario_id: UUID
    owner_name: str
    name: str
    character_name: str
    character_bio: str
    ability_count: int
    challenge_count: int
    challenger_win_rate: float | None = None
    first_victory_avg_challenges: float | None = None
    state: str
    published_at: datetime | None = None


class RosterOut(PublicRosterOut):
    owner_id: int
    guidance: str


class InquiryJobOut(BaseModel):
    kind: Literal["guess", "verify"]
    challenge_id: UUID


class ScenarioRosterProgressOut(BaseModel):
    job: InquiryJobOut | None = None
    roster_id: UUID
    challenger_id: int
    attempts: int
    first_victory_challenges: int | None = None
    cracked_cards: list[dict] = Field(default_factory=list)
    guess_count: int = 0
    guess_credits: int = 0
    guess_rounds: list[dict] = Field(default_factory=list)
    updated_at: datetime | None = None


class ScenarioChallengeHistoryOut(BaseModel):
    id: UUID
    status: str
    is_trial: bool = False
    won: bool | None = None
    guess_attempts: int = 0
    created_at: datetime | None = None
    finished_at: datetime | None = None
    challenger_character_name: str | None = None
    challenger_character_id: UUID | None = None
    strategy: str = ""
    retryable: bool = False
    failure_reason: str | None = None


class ScenarioRosterDetailOut(BaseModel):
    scenario: PublicScenarioOut
    roster: PublicRosterOut
    viewer_role: Literal["owner", "challenger"]
    my_progress: ScenarioRosterProgressOut | None = None
    my_challenges: list[ScenarioChallengeHistoryOut] = Field(default_factory=list)
