"""Closed-period enforcement for journal entries."""
from datetime import date, datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountingPeriod


def today_utc() -> date:
    return datetime.now(timezone.utc).date()


def ensure_date_open(db: Session, organization_id: str, entry_date: date) -> None:
    """Reject writes dated inside a closed period.

    The covering period row is read with FOR SHARE (PostgreSQL), and closing a period
    takes FOR UPDATE on that row, so a post and a close of the same period serialize.
    """
    period = db.scalar(
        select(AccountingPeriod)
        .where(
            AccountingPeriod.organization_id == organization_id,
            AccountingPeriod.start_date <= entry_date,
            AccountingPeriod.end_date >= entry_date,
        )
        .with_for_update(read=True)
    )
    if period is not None and period.status == "closed":
        raise HTTPException(
            status_code=409,
            detail=f"{entry_date.isoformat()} falls in closed period '{period.name}'",
        )
