from decimal import Decimal
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    model_validator,
)


class CoachType(StrEnum):
    HEAD_COACH = "HEAD_COACH"
    ASSISTANT_COACH = "ASSISTANT_COACH"


class SquadAgeCategory(StrEnum):
    U9 = "U9"
    U10 = "U10"
    U11 = "U11"
    U12 = "U12"
    U13 = "U13"
    U14 = "U14"
    U15 = "U15"
    U16 = "U16"
    U17 = "U17"
    U18 = "U18"
    U19 = "U19"
    U20 = "U20"
    U21 = "U21"
    OPEN_SENIOR = "OPEN_SENIOR"


class SquadCategory(StrEnum):
    REGULATED_CLUB = "REGULATED_CLUB"
    UNIVERSITY_SCHOOL = "UNIVERSITY_SCHOOL"


class MembershipType(StrEnum):
    PRIMARY = "PRIMARY"
    LOAN = "LOAN"
    UNIVERSITY = "UNIVERSITY"


class PlayerPositionDetail(StrEnum):
    GK = "GK"
    LB = "LB"
    CB = "CB"
    RB = "RB"
    LWB = "LWB"
    RWB = "RWB"
    CDM = "CDM"
    CM = "CM"
    CAM = "CAM"
    LM = "LM"
    RM = "RM"
    LW = "LW"
    RW = "RW"
    SS = "SS"
    CF = "CF"
    ST = "ST"


class StaffInviteStatus(StrEnum):
    ACCEPTED = "ACCEPTED"
    DECLINED = "DECLINED"


class StaffInviteDecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: StaffInviteStatus


class CoachOnboardingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    coach_type: CoachType = Field(alias="coachType")
    region_state: Annotated[str | None, Field(max_length=100)] = Field(
        default=None,
        alias="regionState",
    )
    bio: Annotated[str | None, Field(max_length=1000)] = None


class SquadCreateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(min_length=2, max_length=100)]
    age_category: SquadAgeCategory = Field(alias="ageCategory")
    squad_category: SquadCategory = Field(
        default=SquadCategory.REGULATED_CLUB,
        alias="squadCategory",
    )
    region_state: Annotated[str | None, Field(max_length=100)] = Field(
        default=None,
        alias="regionState",
    )
    logo_url: AnyHttpUrl | None = Field(default=None, alias="logoUrl")


class AssistantInviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    coach_uuid: Annotated[str | None, Field(pattern=r"^ELC-[0-9]{4}$")] = Field(
        default=None,
        alias="coachUuid",
    )
    user_id: UUID | None = Field(default=None, alias="userId")

    @model_validator(mode="after")
    def require_one_invitee(self) -> "AssistantInviteInput":
        if (self.coach_uuid is None) == (self.user_id is None):
            raise ValueError("Provide exactly one of coachUuid or userId")
        return self


class PlayerInviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID = Field(alias="userId")
    membership_type: MembershipType = Field(
        default=MembershipType.PRIMARY,
        alias="membershipType",
    )


class CreateRosterClaimInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: Annotated[str, Field(min_length=2, max_length=80)] = Field(
        alias="fullName",
    )
    position_detail: PlayerPositionDetail = Field(alias="positionDetail")

    @model_validator(mode="after")
    def normalize_full_name(self) -> "CreateRosterClaimInput":
        self.full_name = self.full_name.strip()
        if len(self.full_name) < 2:
            raise ValueError("fullName must contain at least two characters")
        return self


class CaptainInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID = Field(alias="userId")


class PlayerStatsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    matches_played: Annotated[int, Field(strict=True, ge=0)] = Field(
        alias="matchesPlayed")
    goals: Annotated[int, Field(strict=True, ge=0)]
    assists: Annotated[int, Field(strict=True, ge=0)]
    match_rating: Annotated[Decimal, Field(ge=0, le=10, decimal_places=1)] = Field(
        alias="matchRating")
    is_top_eleven: bool = Field(alias="isTopEleven")
    coach_notes: Annotated[str | None, Field(max_length=2000)] = Field(
        default=None,
        alias="coachNotes",
    )
