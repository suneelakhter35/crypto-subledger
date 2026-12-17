from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounting.service import (
    create_journal_entry,
    post_journal_entry,
    reverse_journal_entry,
    trial_balance,
)
from app.audit import record
from app.db import get_db
from app.auth.dependencies import OrgAccountant, OrgViewer
from app.models import Account
from app.schemas import (
    AccountCreate,
    AccountRead,
    JournalEntryCreate,
    JournalEntryRead,
    ReversalRequest,
    TrialBalanceRead,
)

router = APIRouter(tags=["accounting"])


@router.post("/organizations/{organization_id}/accounts", response_model=AccountRead, status_code=201)
def create_account(
    organization_id: str, payload: AccountCreate, access: OrgAccountant, db: Session = Depends(get_db)
):
    account = Account(organization_id=organization_id, **payload.model_dump())
    db.add(account)
    db.flush()
    record(
        db, organization_id=organization_id, actor_user_id=access.user.id,
        action="account.created", entity_type="account", entity_id=account.id,
        details=payload.model_dump(),
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(account)
    return account


@router.get("/organizations/{organization_id}/accounts", response_model=list[AccountRead])
def list_accounts(organization_id: str, _: OrgViewer, db: Session = Depends(get_db)):
    return db.scalars(
        select(Account).where(Account.organization_id == organization_id).order_by(Account.code)
    ).all()


@router.post(
    "/organizations/{organization_id}/journal-entries",
    response_model=JournalEntryRead,
    status_code=201,
)
def create_entry(
    organization_id: str, payload: JournalEntryCreate, access: OrgAccountant, db: Session = Depends(get_db)
):
    return create_journal_entry(db, organization_id, payload, actor_user_id=access.user.id)


@router.post(
    "/organizations/{organization_id}/journal-entries/{entry_id}/post",
    response_model=JournalEntryRead,
)
def post_entry(
    organization_id: str, entry_id: str, access: OrgAccountant, db: Session = Depends(get_db)
):
    return post_journal_entry(db, organization_id, entry_id, actor_user_id=access.user.id)


@router.post(
    "/organizations/{organization_id}/journal-entries/{entry_id}/reverse",
    response_model=JournalEntryRead,
)
def reverse_entry(
    organization_id: str,
    entry_id: str,
    access: OrgAccountant,
    payload: ReversalRequest | None = None,
    db: Session = Depends(get_db),
):
    return reverse_journal_entry(
        db, organization_id, entry_id,
        actor_user_id=access.user.id,
        entry_date=payload.entry_date if payload else None,
    )


@router.get("/organizations/{organization_id}/trial-balance", response_model=TrialBalanceRead)
def get_trial_balance(organization_id: str, _: OrgViewer, db: Session = Depends(get_db)):
    return trial_balance(db, organization_id)
