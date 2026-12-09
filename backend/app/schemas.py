from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class OrganizationCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    functional_currency: str = Field(default="USD", min_length=3, max_length=3)

    @field_validator("functional_currency")
    @classmethod
    def currency_upper(cls, value: str) -> str:
        return value.upper()


class OrganizationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    functional_currency: str


class AccountCreate(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=160)
    account_type: Literal["asset", "liability", "equity", "income", "expense"]


class AccountRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    code: str
    name: str
    account_type: str
    is_active: bool


class JournalLineCreate(BaseModel):
    account_id: str
    side: Literal["debit", "credit"]
    amount: Decimal = Field(gt=0, max_digits=38, decimal_places=18)
    currency: str = Field(min_length=3, max_length=3)

    @field_validator("currency")
    @classmethod
    def currency_upper(cls, value: str) -> str:
        return value.upper()


class JournalEntryCreate(BaseModel):
    entry_number: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=1, max_length=500)
    source_ref: str = Field(min_length=1, max_length=200)
    lines: list[JournalLineCreate] = Field(min_length=2)


class JournalLineRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    account_id: str
    side: str
    amount: Decimal
    currency: str


class JournalEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    entry_number: str
    description: str
    source_ref: str
    status: str
    reversal_of_id: str | None
    created_at: datetime
    posted_at: datetime | None
    lines: list[JournalLineRead]


class TrialBalanceLine(BaseModel):
    account_id: str
    account_code: str
    account_name: str
    currency: str
    debit: Decimal
    credit: Decimal
    net_debit: Decimal


class TrialBalanceRead(BaseModel):
    organization_id: str
    lines: list[TrialBalanceLine]
    total_debits: dict[str, Decimal]
    total_credits: dict[str, Decimal]
