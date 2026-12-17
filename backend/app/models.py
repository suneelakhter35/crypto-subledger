from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import (
    DDL, JSON, Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index,
    Numeric, String, UniqueConstraint, event,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


def new_id() -> str:
    return str(uuid4())


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    functional_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    accounts: Mapped[list["Account"]] = relationship(back_populates="organization")
    journal_entries: Mapped[list["JournalEntry"]] = relationship(back_populates="organization")


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (UniqueConstraint("organization_id", "code", name="uq_account_org_code"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    code: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    account_type: Mapped[str] = mapped_column(String(24), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    organization: Mapped[Organization] = relationship(back_populates="accounts")


class JournalEntry(Base):
    __tablename__ = "journal_entries"
    __table_args__ = (
        UniqueConstraint("organization_id", "entry_number", name="uq_journal_org_number"),
        UniqueConstraint("reversal_of_id", name="uq_journal_reversal_of"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    entry_number: Mapped[str] = mapped_column(String(40), nullable=False)
    description: Mapped[str] = mapped_column(String(500), nullable=False)
    source_ref: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="draft", nullable=False)
    entry_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    reversal_of_id: Mapped[str | None] = mapped_column(ForeignKey("journal_entries.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    organization: Mapped[Organization] = relationship(back_populates="journal_entries")
    lines: Mapped[list["JournalLine"]] = relationship(back_populates="journal_entry", cascade="all, delete-orphan")


class JournalLine(Base):
    __tablename__ = "journal_lines"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_journal_line_positive_amount"),
        CheckConstraint("side IN ('debit', 'credit')", name="ck_journal_line_side"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    journal_entry_id: Mapped[str] = mapped_column(ForeignKey("journal_entries.id"), nullable=False, index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), nullable=False, index=True)
    side: Mapped[str] = mapped_column(String(6), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(38, 18), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    journal_entry: Mapped[JournalEntry] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship()


class BlockchainWallet(Base):
    __tablename__ = "blockchain_wallets"
    __table_args__ = (
        UniqueConstraint("organization_id", "chain_id", "address", name="uq_wallet_org_chain_address"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    chain_id: Mapped[int] = mapped_column(nullable=False)
    address: Mapped[str] = mapped_column(String(128), nullable=False)
    label: Mapped[str | None] = mapped_column(String(120))
    # Next start block per Etherscan action, e.g. {"txlist": 19000000}. Inclusive: the
    # boundary block is fetched again and deduplicated.
    sync_cursors: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class BlockchainTransaction(Base):
    __tablename__ = "blockchain_transactions"
    __table_args__ = (
        UniqueConstraint("wallet_id", "event_key", name="uq_blockchain_wallet_event"),
        Index("ix_blockchain_org_timestamp", "organization_id", "block_timestamp"),
        CheckConstraint("amount >= 0", name="ck_blockchain_amount_nonnegative"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    wallet_id: Mapped[str] = mapped_column(ForeignKey("blockchain_wallets.id"), nullable=False, index=True)
    event_key: Mapped[str] = mapped_column(String(220), nullable=False)
    chain_id: Mapped[int] = mapped_column(nullable=False)
    tx_hash: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    tx_type: Mapped[str] = mapped_column(String(24), nullable=False)
    log_index: Mapped[int | None] = mapped_column(nullable=True)
    trace_index: Mapped[str | None] = mapped_column(String(128), nullable=True)
    source_event_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    block_number: Mapped[int] = mapped_column(nullable=False)
    block_timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    from_address: Mapped[str | None] = mapped_column(String(128))
    to_address: Mapped[str | None] = mapped_column(String(128))
    asset_symbol: Mapped[str] = mapped_column(String(32), nullable=False)
    asset_contract: Mapped[str | None] = mapped_column(String(128))
    amount: Mapped[Decimal] = mapped_column(Numeric(38, 24), nullable=False)
    fee_amount: Mapped[Decimal | None] = mapped_column(Numeric(38, 24))
    fee_asset: Mapped[str | None] = mapped_column(String(32))
    classification: Mapped[str] = mapped_column(String(32), default="needs_review", nullable=False)
    review_status: Mapped[str] = mapped_column(String(24), default="unreviewed", nullable=False)
    source: Mapped[str] = mapped_column(String(24), nullable=False)
    raw_data: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    raw_record_id: Mapped[str | None] = mapped_column(ForeignKey("raw_source_records.id"), nullable=True)
    import_run_id: Mapped[str | None] = mapped_column(ForeignKey("import_runs.id"), nullable=True, index=True)
    reviewed_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(254), nullable=False, unique=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class OrganizationMembership(Base):
    __tablename__ = "organization_memberships"
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id", name="uq_membership_org_user"),
        CheckConstraint(
            "role IN ('owner', 'admin', 'accountant', 'viewer')", name="ck_membership_role"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    user: Mapped[User] = relationship()


class ApiToken(Base):
    """Opaque bearer token. Only a SHA-256 digest of the secret is stored."""

    __tablename__ = "api_tokens"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    user: Mapped[User] = relationship()


class AccountingPeriod(Base):
    """A date range whose journal entries are locked once the period is closed."""

    __tablename__ = "accounting_periods"
    __table_args__ = (
        CheckConstraint("start_date <= end_date", name="ck_period_dates"),
        CheckConstraint("status IN ('open', 'closed')", name="ck_period_status"),
        Index("ix_period_org_dates", "organization_id", "start_date", "end_date"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(8), default="open", nullable=False)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class AuditEvent(Base):
    """Append-only record of a change. Never updated or deleted (enforced in app and DB)."""

    __tablename__ = "audit_events"
    __table_args__ = (
        Index("ix_audit_org_created", "organization_id", "created_at"),
        Index("ix_audit_entity", "organization_id", "entity_type", "entity_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False)
    actor_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(40), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(64), nullable=False)
    details: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


# Database-level append-only guard. The same statements are issued by migration 0004.
AUDIT_SQLITE_TRIGGERS = [
    "CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
    "CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
]
AUDIT_POSTGRES_TRIGGERS = [
    "CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger AS $$ "
    "BEGIN RAISE EXCEPTION 'audit_events is append-only'; END; $$ LANGUAGE plpgsql",
    "CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events "
    "FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()",
    "CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events "
    "FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only()",
]
for _sql in AUDIT_SQLITE_TRIGGERS:
    event.listen(AuditEvent.__table__, "after_create", DDL(_sql).execute_if(dialect="sqlite"))
for _sql in AUDIT_POSTGRES_TRIGGERS:
    event.listen(AuditEvent.__table__, "after_create", DDL(_sql).execute_if(dialect="postgresql"))


class ImportRun(Base):
    """One provider sync of one wallet. Progress is committed page by page."""

    __tablename__ = "import_runs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed')", name="ck_import_run_status"
        ),
        CheckConstraint(
            "(wallet_id IS NULL) <> (exchange_account_id IS NULL)", name="ck_import_run_one_target"
        ),
        Index("ix_import_runs_wallet_status", "wallet_id", "status"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    wallet_id: Mapped[str | None] = mapped_column(ForeignKey("blockchain_wallets.id"), nullable=True)
    exchange_account_id: Mapped[str | None] = mapped_column(
        ForeignKey("exchange_accounts.id"), nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(String(24), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="queued")
    requested_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    stats: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    error: Mapped[str | None] = mapped_column(String(1000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RawSourceRecord(Base):
    """Provider payload exactly as received (minus volatile fields), kept for provenance.

    A changed payload for the same external key is stored as a new row, never overwritten.
    """

    __tablename__ = "raw_source_records"
    __table_args__ = (
        UniqueConstraint(
            "wallet_id", "source", "record_type", "external_key", "payload_sha256",
            name="uq_raw_record_version",
        ),
        UniqueConstraint(
            "exchange_account_id", "source", "record_type", "external_key", "payload_sha256",
            name="uq_raw_record_exchange_version",
        ),
        CheckConstraint(
            "(wallet_id IS NULL) <> (exchange_account_id IS NULL)", name="ck_raw_record_one_target"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    wallet_id: Mapped[str | None] = mapped_column(ForeignKey("blockchain_wallets.id"), nullable=True, index=True)
    exchange_account_id: Mapped[str | None] = mapped_column(
        ForeignKey("exchange_accounts.id"), nullable=True, index=True
    )
    import_run_id: Mapped[str | None] = mapped_column(ForeignKey("import_runs.id"), index=True)
    source: Mapped[str] = mapped_column(String(24), nullable=False)
    record_type: Mapped[str] = mapped_column(String(32), nullable=False)
    external_key: Mapped[str] = mapped_column(String(220), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    payload_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ExchangeAccount(Base):
    """An exchange account whose history arrives as CSV exports, or ("apna") an imported Apna SubLedger register."""

    __tablename__ = "exchange_accounts"
    __table_args__ = (
        UniqueConstraint("organization_id", "exchange", "label", name="uq_exchange_account_label"),
        CheckConstraint(
            "exchange IN ('coinbase', 'binance', 'kraken', 'other', 'apna')", name="ck_exchange_account_exchange"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    exchange: Mapped[str] = mapped_column(String(16), nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ExchangeEvent(Base):
    """Canonical single-asset movement on an exchange account.

    A trade row becomes several events (base leg, quote leg, fee) sharing `group_ref`.
    """

    __tablename__ = "exchange_events"
    __table_args__ = (
        UniqueConstraint("account_id", "event_key", name="uq_exchange_event_key"),
        CheckConstraint("amount >= 0", name="ck_exchange_amount_nonnegative"),
        CheckConstraint("direction IN ('in', 'out')", name="ck_exchange_direction"),
        Index("ix_exchange_events_account_time", "account_id", "occurred_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("exchange_accounts.id"), nullable=False)
    event_key: Mapped[str] = mapped_column(String(220), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    event_type: Mapped[str] = mapped_column(String(16), nullable=False)
    direction: Mapped[str] = mapped_column(String(3), nullable=False)
    asset: Mapped[str] = mapped_column(String(32), nullable=False)
    source_asset: Mapped[str] = mapped_column(String(32), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(38, 24), nullable=False)
    price: Mapped[Decimal | None] = mapped_column(Numeric(38, 18))
    price_currency: Mapped[str | None] = mapped_column(String(16))
    fee_amount: Mapped[Decimal | None] = mapped_column(Numeric(38, 24))
    fee_asset: Mapped[str | None] = mapped_column(String(32))
    external_id: Mapped[str | None] = mapped_column(String(128))
    group_ref: Mapped[str | None] = mapped_column(String(128), index=True)
    source_type: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[str | None] = mapped_column(String(500))
    classification: Mapped[str] = mapped_column(String(32), default="needs_review", nullable=False)
    review_status: Mapped[str] = mapped_column(String(24), default="unreviewed", nullable=False)
    reviewed_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    review_note: Mapped[str | None] = mapped_column(String(500))
    raw_record_id: Mapped[str | None] = mapped_column(ForeignKey("raw_source_records.id"))
    import_run_id: Mapped[str | None] = mapped_column(ForeignKey("import_runs.id"), index=True)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketPrice(Base):
    """A closed daily candle from a public market-data source. Shared by all organizations.

    Only finished UTC days are stored, so a cached price never changes.
    """

    __tablename__ = "market_prices"
    __table_args__ = (
        UniqueConstraint("source", "symbol", "kind", "price_date", name="uq_market_price"),
        CheckConstraint("price > 0", name="ck_market_price_positive"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    symbol: Mapped[str] = mapped_column(String(32), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    price_date: Mapped[date] = mapped_column(Date, nullable=False)
    price: Mapped[Decimal] = mapped_column(Numeric(38, 18), nullable=False)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class PriceMapping(Base):
    """Which market symbol prices an asset in this organization.

    `asset` is an exact ticker (as Apna SubLedger's mappings were) or, for on-chain tokens,
    "token:<chain_id>:<contract>", because token tickers are chosen by whoever deployed them.
    """

    __tablename__ = "price_mappings"
    __table_args__ = (UniqueConstraint("organization_id", "asset", name="uq_price_mapping_asset"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False, index=True)
    asset: Mapped[str] = mapped_column(String(120), nullable=False)
    market_symbol: Mapped[str] = mapped_column(String(20), nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class EventValuation(Base):
    """The value of one imported event in a currency, from market data or entered by hand.

    Prices that arrived with the import stay on the event; this records valuations added later.
    """

    __tablename__ = "event_valuations"
    __table_args__ = (
        UniqueConstraint("event_kind", "event_id", "currency", name="uq_event_valuation"),
        CheckConstraint("event_kind IN ('blockchain', 'exchange')", name="ck_valuation_event_kind"),
        CheckConstraint("method IN ('market', 'manual')", name="ck_valuation_method"),
        CheckConstraint("unit_price >= 0", name="ck_valuation_price_nonnegative"),
        Index("ix_event_valuations_org_kind", "organization_id", "event_kind"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), nullable=False)
    event_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(38, 18), nullable=False)
    method: Mapped[str] = mapped_column(String(8), nullable=False)
    source_detail: Mapped[str] = mapped_column(String(300), nullable=False)
    price_date: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(String(500))
    valued_by_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    valued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
