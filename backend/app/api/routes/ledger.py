from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounting.service import (
    create_journal_entry,
    get_organization,
    post_journal_entry,
    reverse_journal_entry,
    trial_balance,
)
from app.db import get_db
from app.models import Account, Organization
from app.schemas import (
    AccountCreate,
    AccountRead,
    JournalEntryCreate,
    JournalEntryRead,
    OrganizationCreate,
    OrganizationRead,
    TrialBalanceRead,
)

router = APIRouter(tags=["accounting"])


@router.post("/organizations", response_model=OrganizationRead, status_code=status.HTTP_201_CREATED)
def create_organization(payload: OrganizationCreate, db: Session = Depends(get_db)):
    organization = Organization(name=payload.name, functional_currency=payload.functional_currency)
    db.add(organization)
    db.commit()
    db.refresh(organization)
    return organization


@router.post("/organizations/{organization_id}/accounts", response_model=AccountRead, status_code=201)
def create_account(organization_id: str, payload: AccountCreate, db: Session = Depends(get_db)):
    get_organization(db, organization_id)
    account = Account(organization_id=organization_id, **payload.model_dump())
    db.add(account)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(account)
    return account


@router.get("/organizations/{organization_id}/accounts", response_model=list[AccountRead])
def list_accounts(organization_id: str, db: Session = Depends(get_db)):
    get_organization(db, organization_id)
    return db.scalars(
        select(Account).where(Account.organization_id == organization_id).order_by(Account.code)
    ).all()


@router.post(
    "/organizations/{organization_id}/journal-entries",
    response_model=JournalEntryRead,
    status_code=201,
)
def create_entry(organization_id: str, payload: JournalEntryCreate, db: Session = Depends(get_db)):
    return create_journal_entry(db, organization_id, payload)


@router.post(
    "/organizations/{organization_id}/journal-entries/{entry_id}/post",
    response_model=JournalEntryRead,
)
def post_entry(organization_id: str, entry_id: str, db: Session = Depends(get_db)):
    return post_journal_entry(db, organization_id, entry_id)


@router.post(
    "/organizations/{organization_id}/journal-entries/{entry_id}/reverse",
    response_model=JournalEntryRead,
)
def reverse_entry(organization_id: str, entry_id: str, db: Session = Depends(get_db)):
    return reverse_journal_entry(db, organization_id, entry_id)


@router.get("/organizations/{organization_id}/trial-balance", response_model=TrialBalanceRead)
def get_trial_balance(organization_id: str, db: Session = Depends(get_db)):
    return trial_balance(db, organization_id)
