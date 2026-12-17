from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.auth.dependencies import OrgAccountant, OrgViewer
from app.db import get_db
from app.exchange.csv_formats import CsvFormatError
from app.exchange.importer import import_csv
from app.models import ExchangeAccount, ExchangeEvent, ImportRun, new_id
from app.pricing.service import attach_valuations
from app.review import apply_review
from app.schemas import (
    EventClassification, EventReviewUpdate, ExchangeAccountCreate, ExchangeAccountRead,
    ExchangeEventRead, ImportRunRead, ReviewStatus,
)

router = APIRouter(prefix="/organizations/{organization_id}", tags=["exchange"])
DB = Annotated[Session, Depends(get_db)]
MAX_UPLOAD_BYTES = 20 * 1024 * 1024


def _account(db: Session, organization_id: str, account_id: str) -> ExchangeAccount:
    account = db.scalar(select(ExchangeAccount).where(
        ExchangeAccount.id == account_id, ExchangeAccount.organization_id == organization_id
    ))
    if account is None:
        raise HTTPException(status_code=404, detail="Exchange account not found in this organization")
    return account


@router.post("/exchange-accounts", response_model=ExchangeAccountRead, status_code=status.HTTP_201_CREATED)
def create_account(organization_id: str, payload: ExchangeAccountCreate, access: OrgAccountant, db: DB):
    account = ExchangeAccount(id=new_id(), organization_id=organization_id, **payload.model_dump())
    db.add(account)
    record_audit(
        db, organization_id=organization_id, actor_user_id=access.user.id,
        action="exchange_account.created", entity_type="exchange_account", entity_id=account.id,
        details=payload.model_dump(),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this exchange and label already exists")
    db.refresh(account)
    return account


@router.get("/exchange-accounts", response_model=list[ExchangeAccountRead])
def list_accounts(organization_id: str, _: OrgViewer, db: DB):
    return db.scalars(
        select(ExchangeAccount).where(ExchangeAccount.organization_id == organization_id)
        .order_by(ExchangeAccount.exchange, ExchangeAccount.label)
    ).all()


@router.post(
    "/exchange-accounts/{account_id}/imports", response_model=ImportRunRead, status_code=status.HTTP_201_CREATED
)
def upload_csv(
    organization_id: str,
    account_id: str,
    access: OrgAccountant,
    db: DB,
    file: Annotated[UploadFile, File(description="CSV export from the exchange")],
):
    account = _account(db, organization_id, account_id)
    if account.exchange == "apna":
        raise HTTPException(
            status_code=422,
            detail="This account holds an imported Apna SubLedger backup. Upload exchange CSVs to an exchange account.",
        )
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"File is larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    if not content.strip():
        raise HTTPException(status_code=422, detail="The file is empty")
    try:
        run = import_csv(db, account, content, file.filename, access.user.id)
    except CsvFormatError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(exc))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Another import of this account ran at the same time. Retry; rows already imported are skipped.",
        )
    db.refresh(run)
    return run


@router.get("/exchange-accounts/{account_id}/imports", response_model=list[ImportRunRead])
def list_imports(organization_id: str, account_id: str, _: OrgViewer, db: DB,
                 limit: int = Query(default=50, ge=1, le=200)):
    _account(db, organization_id, account_id)
    return db.scalars(
        select(ImportRun).where(ImportRun.exchange_account_id == account_id)
        .order_by(ImportRun.created_at.desc()).limit(limit)
    ).all()


@router.get("/exchange-accounts/{account_id}/events", response_model=list[ExchangeEventRead])
def list_events(
    organization_id: str,
    account_id: str,
    _: OrgViewer,
    db: DB,
    review_status: ReviewStatus | None = None,
    classification: EventClassification | None = None,
    asset: str | None = Query(default=None, max_length=32),
    group_ref: str | None = Query(default=None, max_length=128),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    _account(db, organization_id, account_id)
    query = select(ExchangeEvent).where(
        ExchangeEvent.organization_id == organization_id, ExchangeEvent.account_id == account_id
    )
    if review_status:
        query = query.where(ExchangeEvent.review_status == review_status)
    if classification:
        query = query.where(ExchangeEvent.classification == classification)
    if asset:
        query = query.where(ExchangeEvent.asset == asset.upper())
    if group_ref:
        query = query.where(ExchangeEvent.group_ref == group_ref)
    events = db.scalars(
        query.order_by(ExchangeEvent.occurred_at.desc(), ExchangeEvent.event_key).limit(limit).offset(offset)
    ).all()
    return attach_valuations(db, organization_id, "exchange", list(events))


@router.patch("/exchange-events/{event_id}", response_model=ExchangeEventRead)
def review_event(organization_id: str, event_id: str, payload: EventReviewUpdate, access: OrgAccountant, db: DB):
    event = db.scalar(select(ExchangeEvent).where(
        ExchangeEvent.id == event_id, ExchangeEvent.organization_id == organization_id
    ).with_for_update())
    if event is None:
        raise HTTPException(status_code=404, detail="Event not found in this organization")
    apply_review(db, event, payload, organization_id=organization_id, actor_user_id=access.user.id,
                 entity_type="exchange_event")
    db.commit()
    db.refresh(event)
    return event
