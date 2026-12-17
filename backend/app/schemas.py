from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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
    entry_date: date | None = Field(default=None, description="Accounting date; defaults to today (UTC)")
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
    entry_date: date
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


class WalletCreate(BaseModel):
    chain_id: int = Field(gt=0)
    address: str = Field(min_length=42, max_length=42)
    label: str | None = Field(default=None, max_length=120)

    @field_validator("address")
    @classmethod
    def valid_eth_address(cls, value: str) -> str:
        if not value.startswith("0x") or len(value) != 42:
            raise ValueError("Expected a 20-byte 0x-prefixed EVM address")
        try:
            int(value[2:], 16)
        except ValueError as exc:
            raise ValueError("Wallet address must be hexadecimal") from exc
        return value.lower()


class WalletRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    chain_id: int
    address: str
    label: str | None


class BlockchainEventCreate(BaseModel):
    tx_hash: str = Field(min_length=66, max_length=66)
    tx_type: Literal["normal", "internal", "erc20", "erc721", "erc1155"]
    log_index: int | None = Field(default=None, ge=0)
    trace_index: str | None = Field(default=None, min_length=1, max_length=128)
    block_number: int = Field(ge=0)
    block_timestamp: datetime
    from_address: str | None = Field(default=None, max_length=128)
    to_address: str | None = Field(default=None, max_length=128)
    asset_symbol: str = Field(min_length=1, max_length=32)
    asset_contract: str | None = Field(default=None, max_length=128)
    amount: Decimal = Field(ge=0, max_digits=38, decimal_places=24)
    fee_amount: Decimal | None = Field(default=None, ge=0, max_digits=38, decimal_places=24)
    fee_asset: str | None = Field(default=None, max_length=32)
    raw_data: dict = Field(default_factory=dict)

    @field_validator("tx_hash")
    @classmethod
    def tx_hash_hex(cls, value: str) -> str:
        if not value.startswith("0x"):
            raise ValueError("Transaction hash must start with 0x")
        try:
            int(value[2:], 16)
        except ValueError as exc:
            raise ValueError("Transaction hash must be hexadecimal") from exc
        return value.lower()

    @model_validator(mode="after")
    def require_event_index(self):
        if self.tx_type in {"erc20", "erc721", "erc1155"} and self.log_index is None:
            raise ValueError("Token transfer events require log_index for reliable deduplication")
        if self.tx_type == "internal" and self.trace_index is None:
            raise ValueError("Internal transfers require trace_index for reliable deduplication")
        if self.tx_type != "internal" and self.trace_index is not None:
            raise ValueError("trace_index is only valid for internal transfers")
        if self.tx_type not in {"erc20", "erc721", "erc1155"} and self.log_index is not None:
            raise ValueError("log_index is only valid for token log events")
        return self


class BlockchainBatchCreate(BaseModel):
    source: Literal["etherscan_csv", "etherscan_api"]
    events: list[BlockchainEventCreate] = Field(min_length=1, max_length=500)


class BlockchainEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    wallet_id: str
    event_key: str
    chain_id: int
    tx_hash: str
    tx_type: str
    log_index: int | None
    trace_index: str | None
    block_number: int
    block_timestamp: datetime
    from_address: str | None
    to_address: str | None
    asset_symbol: str
    asset_contract: str | None
    amount: Decimal
    fee_amount: Decimal | None
    fee_asset: str | None
    classification: str
    review_status: str
    source: str
    imported_at: datetime


class BlockchainBatchResult(BaseModel):
    wallet_id: str
    received: int
    inserted: int
    duplicates: int
    events: list[BlockchainEventRead]


def _normalize_email(value: str) -> str:
    value = value.strip().lower()
    local, sep, domain = value.partition("@")
    if not sep or not local or "." not in domain or " " in value or "@" in domain:
        raise ValueError("Enter a valid email address")
    return value


Role = Literal["owner", "admin", "accountant", "viewer"]


class UserCreate(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=12, max_length=256)

    @field_validator("email")
    @classmethod
    def email_valid(cls, value: str) -> str:
        return _normalize_email(value)


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)

    @field_validator("email")
    @classmethod
    def email_lower(cls, value: str) -> str:
        return value.strip().lower()


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str


class TokenRead(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_at: datetime


class OrganizationMembershipSummary(OrganizationRead):
    role: Role


class MembershipCreate(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    role: Role

    @field_validator("email")
    @classmethod
    def email_valid(cls, value: str) -> str:
        return _normalize_email(value)


class MembershipUpdate(BaseModel):
    role: Role


class MembershipRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    user_id: str
    role: str
    email: str


class ReversalRequest(BaseModel):
    entry_date: date | None = Field(default=None, description="Reversal date; defaults to today (UTC)")


class PeriodCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    start_date: date
    end_date: date

    @model_validator(mode="after")
    def dates_ordered(self):
        if self.start_date > self.end_date:
            raise ValueError("start_date must be on or before end_date")
        return self


class PeriodReopen(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


class PeriodRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    name: str
    start_date: date
    end_date: date
    status: str
    closed_at: datetime | None
    closed_by_user_id: str | None


class AuditEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organization_id: str
    actor_user_id: str | None
    action: str
    entity_type: str
    entity_id: str
    details: dict
    created_at: datetime
