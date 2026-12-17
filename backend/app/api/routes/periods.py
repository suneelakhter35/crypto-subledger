from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit import record
from app.auth.dependencies import OrgAdmin, OrgViewer
from app.db import get_db
from app.models import AccountingPeriod, JournalEntry, Organization
from app.schemas import PeriodCreate, PeriodRead, PeriodReopen

router = APIRouter(prefix="/organizations/{organization_id}/periods", tags=["periods"])
DB = Annotated[Session, Depends(get_db)]


def _locked_period(db: Session, organization_id: str, period_id: str) -> AccountingPeriod:
    period = db.scalar(
        select(AccountingPeriod)
        .where(AccountingPeriod.id == period_id, AccountingPeriod.organization_id == organization_id)
        .with_for_update()
    )
    if period is None:
        raise HTTPException(status_code=404, detail="Period not found")
    return period


@router.get("", response_model=list[PeriodRead])
def list_periods(access: OrgViewer, db: DB):
    return db.scalars(
        select(AccountingPeriod)
        .where(AccountingPeriod.organization_id == access.organization_id)
        .order_by(AccountingPeriod.start_date)
    ).all()


@router.post("", response_model=PeriodRead, status_code=status.HTTP_201_CREATED)
def create_period(payload: PeriodCreate, access: OrgAdmin, db: DB):
    # Lock the organization row so concurrent creates cannot both pass the overlap check.
    db.scalar(select(Organization).where(Organization.id == access.organization_id).with_for_update())
    overlap = db.scalar(
        select(AccountingPeriod).where(
            AccountingPeriod.organization_id == access.organization_id,
            AccountingPeriod.start_date <= payload.end_date,
            AccountingPeriod.end_date >= payload.start_date,
        )
    )
    if overlap is not None:
        raise HTTPException(status_code=409, detail=f"Overlaps existing period '{overlap.name}'")
    period = AccountingPeriod(organization_id=access.organization_id, status="open", **payload.model_dump())
    db.add(period)
    db.flush()
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="period.created", entity_type="period", entity_id=period.id,
        details=payload.model_dump(),
    )
    db.commit()
    db.refresh(period)
    return period


@router.post("/{period_id}/close", response_model=PeriodRead)
def close_period(period_id: str, access: OrgAdmin, db: DB):
    period = _locked_period(db, access.organization_id, period_id)
    if period.status == "closed":
        raise HTTPException(status_code=409, detail="Period is already closed")
    drafts = db.scalar(
        select(func.count()).select_from(JournalEntry).where(
            JournalEntry.organization_id == access.organization_id,
            JournalEntry.status == "draft",
            JournalEntry.entry_date >= period.start_date,
            JournalEntry.entry_date <= period.end_date,
        )
    )
    if drafts:
        raise HTTPException(
            status_code=409,
            detail=f"{drafts} draft journal entr{'y' if drafts == 1 else 'ies'} dated in this period; "
                   "post or move them before closing",
        )
    period.status = "closed"
    period.closed_at = datetime.now(timezone.utc)
    period.closed_by_user_id = access.user.id
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="period.closed", entity_type="period", entity_id=period.id,
        details={"name": period.name, "start_date": period.start_date, "end_date": period.end_date},
    )
    db.commit()
    db.refresh(period)
    return period


@router.post("/{period_id}/reopen", response_model=PeriodRead)
def reopen_period(period_id: str, payload: PeriodReopen, access: OrgAdmin, db: DB):
    period = _locked_period(db, access.organization_id, period_id)
    if period.status != "closed":
        raise HTTPException(status_code=409, detail="Only closed periods can be reopened")
    previous = {"closed_at": period.closed_at, "closed_by_user_id": period.closed_by_user_id}
    period.status = "open"
    period.closed_at = None
    period.closed_by_user_id = None
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="period.reopened", entity_type="period", entity_id=period.id,
        details={"name": period.name, "reason": payload.reason, **previous},
    )
    db.commit()
    db.refresh(period)
    return period
