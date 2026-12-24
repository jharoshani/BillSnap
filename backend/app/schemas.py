from datetime import date
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

from app.time_utils import current_local_date

EmailAddress = Annotated[EmailStr, Field(max_length=254)]


class RequestOtp(BaseModel):
    email: EmailAddress


class VerifyOtp(BaseModel):
    email: EmailAddress
    code: str = Field(pattern=r"^\d{6}$")
    invite_token: str | None = Field(default=None, min_length=20, max_length=200)


class UpdateProfile(BaseModel):
    display_name: str = Field(min_length=1, max_length=64)

    @field_validator("display_name")
    @classmethod
    def trim_display_name(cls, value: str) -> str:
        name = value.strip()
        if not name:
            raise ValueError("Enter a name.")
        return name


class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=48)
    member_emails: list[EmailAddress] = Field(default_factory=list, max_length=50)

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str) -> str:
        name = value.strip()
        if not name:
            raise ValueError("Enter a group name.")
        return name


class MemberCreate(BaseModel):
    email: EmailAddress


class InviteAccept(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class SplitMember(BaseModel):
    member_id: str = Field(min_length=1, max_length=100)
    shares: int = Field(ge=0, le=1000000)


class ExpenseInput(BaseModel):
    topic: str = Field(min_length=1, max_length=80)
    date: date
    amount: Decimal = Field(gt=0, max_digits=14)
    paid_by_member_id: str = Field(min_length=1, max_length=100)
    splits: list[SplitMember] = Field(min_length=1, max_length=100)

    @field_validator("topic")
    @classmethod
    def trim_topic(cls, value: str) -> str:
        topic = value.strip()
        if not topic:
            raise ValueError("Enter a topic.")
        return topic

    @field_validator("date")
    @classmethod
    def date_cannot_be_future(cls, value: date) -> date:
        if value > current_local_date():
            raise ValueError("Expense date cannot be in the future.")
        return value

    @model_validator(mode="after")
    def validate_split_members(self):
        member_ids = [split.member_id for split in self.splits]
        if len(set(member_ids)) != len(member_ids):
            raise ValueError("Each group member can appear only once in a split.")
        if sum(split.shares for split in self.splits) <= 0:
            raise ValueError("At least one selected member must have a share.")
        return self
