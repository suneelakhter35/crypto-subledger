from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.accounting.periods import ensure_date_open, today_utc
from app.audit import record
from app.models import Account, JournalEntry, JournalLine, Organization, new_id
from app.schemas import JournalEntryCreate


def get_organization(db: Session, organization_id: str) -> Organization:
    organization = db.get(Organization, organization_id)
    if organization is None:
        raise HTTPException(status_code=404, detail="Organization not found")
    return organization


def create_journal_entry(
    db: Session, organization_id: str, payload: JournalEntryCreate, actor_user_id: str | None = None
) -> JournalEntry:
    get_organization(db, organization_id)
    entry_date = payload.entry_date or today_utc()
    ensure_date_open(db, organization_id, entry_date)
    account_ids = {line.account_id for line in payload.lines}
    accounts = db.scalars(
        select(Account).where(
            Account.organization_id == organization_id,
            Account.id.in_(account_ids),
            Account.is_active.is_(True),
        )
    ).all()
    if len(accounts) != len(account_ids):
        raise HTTPException(status_code=422, detail="One or more accounts are missing, inactive, or outside this organization")

    entry = JournalEntry(
        id=new_id(),
        organization_id=organization_id,
        entry_number=payload.entry_number,
        description=payload.description,
        source_ref=payload.source_ref,
        status="draft",
        entry_date=entry_date,
        lines=[
            JournalLine(
                account_id=line.account_id,
                side=line.side,
                amount=line.amount,
                currency=line.currency,
            )
            for line in payload.lines
        ],
    )
    db.add(entry)
    record(
        db, organization_id=organization_id, actor_user_id=actor_user_id,
        action="journal_entry.created", entity_type="journal_entry", entity_id=entry.id,
        details={"entry_number": entry.entry_number, "entry_date": entry_date,
                 "line_count": len(entry.lines)},
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Entry number already exists in this organization")
    return db.scalar(
        select(JournalEntry).options(joinedload(JournalEntry.lines))
        .where(JournalEntry.id == entry.id)
    )


def post_journal_entry(
    db: Session, organization_id: str, entry_id: str, actor_user_id: str | None = None
) -> JournalEntry:
    entry = db.scalar(
        select(JournalEntry)
        .where(JournalEntry.id == entry_id, JournalEntry.organization_id == organization_id)
        .with_for_update()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Journal entry not found")
    if entry.status != "draft":
        raise HTTPException(status_code=409, detail="Only draft journal entries can be posted")
    ensure_date_open(db, organization_id, entry.entry_date)
    totals: dict[str, dict[str, Decimal]] = defaultdict(lambda: {"debit": Decimal("0"), "credit": Decimal("0")})
    for line in entry.lines:
        totals[line.currency][line.side] += line.amount
    if not totals or any(v["debit"] != v["credit"] for v in totals.values()):
        raise HTTPException(status_code=422, detail="Journal entry must balance debits and credits for each currency")
    entry.status = "posted"
    entry.posted_at = datetime.now(timezone.utc)
    record(
        db, organization_id=organization_id, actor_user_id=actor_user_id,
        action="journal_entry.posted", entity_type="journal_entry", entity_id=entry.id,
        details={"entry_number": entry.entry_number, "entry_date": entry.entry_date,
                 "totals": {c: v["debit"] for c, v in totals.items()}},
    )
    db.commit()
    db.refresh(entry)
    return entry


def reverse_journal_entry(
    db: Session,
    organization_id: str,
    entry_id: str,
    actor_user_id: str | None = None,
    entry_date: date | None = None,
) -> JournalEntry:
    original = db.scalar(
        select(JournalEntry).options(joinedload(JournalEntry.lines))
        .where(JournalEntry.id == entry_id, JournalEntry.organization_id == organization_id)
    )
    if original is None:
        raise HTTPException(status_code=404, detail="Journal entry not found")
    if original.status != "posted":
        raise HTTPException(status_code=409, detail="Only posted journal entries can be reversed")
    existing = db.scalar(select(JournalEntry).where(JournalEntry.reversal_of_id == original.id))
    if existing:
        raise HTTPException(status_code=409, detail="Journal entry already has a reversal")
    reversal_date = entry_date or today_utc()
    ensure_date_open(db, organization_id, reversal_date)

    reversal = JournalEntry(
        id=new_id(),
        organization_id=organization_id,
        entry_number=f"REV-{original.entry_number}",
        description=f"Reversal: {original.description}",
        source_ref=f"reversal:{original.source_ref}",
        status="posted",
        entry_date=reversal_date,
        reversal_of_id=original.id,
        posted_at=datetime.now(timezone.utc),
        lines=[
            JournalLine(
                account_id=line.account_id,
                side="credit" if line.side == "debit" else "debit",
                amount=line.amount,
                currency=line.currency,
            )
            for line in original.lines
        ],
    )
    db.add(reversal)
    record(
        db, organization_id=organization_id, actor_user_id=actor_user_id,
        action="journal_entry.reversed", entity_type="journal_entry", entity_id=original.id,
        details={"reversal_id": reversal.id, "entry_number": original.entry_number,
                 "reversal_date": reversal_date},
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return db.scalar(
        select(JournalEntry).options(joinedload(JournalEntry.lines))
        .where(JournalEntry.id == reversal.id)
    )


def trial_balance(db: Session, organization_id: str) -> dict:
    get_organization(db, organization_id)
    rows = db.execute(
        select(Account, JournalLine)
        .join(JournalLine, JournalLine.account_id == Account.id)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .where(
            Account.organization_id == organization_id,
            JournalEntry.organization_id == organization_id,
            JournalEntry.status == "posted",
        )
    ).all()
    balances: dict[tuple[str, str], dict[str, Decimal]] = {}
    for account, line in rows:
        key = (account.id, line.currency)
        bucket = balances.setdefault(key, {"debit": Decimal("0"), "credit": Decimal("0")})
        bucket[line.side] += line.amount

    lines = []
    debit_totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    credit_totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    for (account_id, currency), values in balances.items():
        debit, credit = values["debit"], values["credit"]
        account = next(a for a, _ in rows if a.id == account_id)
        lines.append({
            "account_id": account_id,
            "account_code": account.code,
            "account_name": account.name,
            "currency": currency,
            "debit": debit,
            "credit": credit,
            "net_debit": debit - credit,
        })
        debit_totals[currency] += debit
        credit_totals[currency] += credit
    return {
        "organization_id": organization_id,
        "lines": lines,
        "total_debits": dict(debit_totals),
        "total_credits": dict(credit_totals),
    }
