from collections.abc import Callable
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.auth.dependencies import OrgAccountant, OrgViewer
from app.blockchain.deps import get_etherscan_client_factory, get_etherscan_settings, get_session_factory
from app.blockchain.etherscan import NATIVE_ASSET, EtherscanClient, EtherscanSettings
from app.blockchain.ingest import ingest_events
from app.blockchain.sync import ACTIVE_STATUSES, SOURCE as ETHERSCAN_SOURCE, fail_stale_runs, run_etherscan_sync
from app.db import get_db
from app.models import BlockchainTransaction, BlockchainWallet, ImportRun, new_id
from app.schemas import (
    BlockchainBatchCreate, BlockchainBatchResult, BlockchainEventRead, EventClassification,
    EventReviewUpdate, ImportRunRead, ReviewStatus, WalletCreate, WalletRead,
)

router = APIRouter(prefix="/organizations/{organization_id}/blockchain", tags=["blockchain"])
DB = Annotated[Session, Depends(get_db)]


def _wallet(db: Session, organization_id: str, wallet_id: str, lock: bool = False) -> BlockchainWallet:
    query = select(BlockchainWallet).where(
        BlockchainWallet.id == wallet_id, BlockchainWallet.organization_id == organization_id
    )
    if lock:
        query = query.with_for_update()
    wallet = db.scalar(query)
    if wallet is None:
        raise HTTPException(status_code=404, detail="Wallet not found in this organization")
    return wallet


@router.post("/wallets", response_model=WalletRead, status_code=status.HTTP_201_CREATED)
def add_wallet(organization_id: str, payload: WalletCreate, access: OrgAccountant, db: DB):
    wallet = BlockchainWallet(id=new_id(), organization_id=organization_id, **payload.model_dump())
    db.add(wallet)
    record_audit(
        db, organization_id=organization_id, actor_user_id=access.user.id,
        action="wallet.added", entity_type="wallet", entity_id=wallet.id,
        details=payload.model_dump(),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This wallet is already registered for this chain and organization")
    db.refresh(wallet)
    return wallet


@router.get("/wallets", response_model=list[WalletRead])
def list_wallets(organization_id: str, _: OrgViewer, db: DB):
    return db.scalars(
        select(BlockchainWallet)
        .where(BlockchainWallet.organization_id == organization_id)
        .order_by(BlockchainWallet.created_at)
    ).all()


@router.post("/wallets/{wallet_id}/events", response_model=BlockchainBatchResult)
def import_events(
    organization_id: str, wallet_id: str, payload: BlockchainBatchCreate, access: OrgAccountant, db: DB
):
    wallet = _wallet(db, organization_id, wallet_id)
    result = ingest_events(db, wallet, payload.source, [(e, None) for e in payload.events])
    if result.inserted:
        record_audit(
            db, organization_id=organization_id, actor_user_id=access.user.id,
            action="wallet.events_imported", entity_type="wallet", entity_id=wallet.id,
            details={"source": payload.source, "received": len(payload.events),
                     "inserted": result.inserted, "duplicates": result.duplicates},
        )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Another import inserted one or more events concurrently. Retry the batch; existing events will be skipped.",
        )
    for record in result.created:
        db.refresh(record)
    return BlockchainBatchResult(
        wallet_id=wallet.id, received=len(payload.events), inserted=result.inserted,
        duplicates=result.duplicates, events=result.created,
    )


@router.get("/wallets/{wallet_id}/events", response_model=list[BlockchainEventRead])
def list_events(
    organization_id: str,
    wallet_id: str,
    _: OrgViewer,
    db: DB,
    review_status: ReviewStatus | None = None,
    classification: EventClassification | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    _wallet(db, organization_id, wallet_id)
    query = select(BlockchainTransaction).where(
        BlockchainTransaction.organization_id == organization_id,
        BlockchainTransaction.wallet_id == wallet_id,
    )
    if review_status:
        query = query.where(BlockchainTransaction.review_status == review_status)
    if classification:
        query = query.where(BlockchainTransaction.classification == classification)
    return db.scalars(
        query.order_by(BlockchainTransaction.block_number.desc(), BlockchainTransaction.event_key)
        .limit(limit).offset(offset)
    ).all()


@router.patch("/events/{event_id}", response_model=BlockchainEventRead)
def review_event(organization_id: str, event_id: str, payload: EventReviewUpdate, access: OrgAccountant, db: DB):
    event = db.scalar(
        select(BlockchainTransaction).where(
            BlockchainTransaction.id == event_id,
            BlockchainTransaction.organization_id == organization_id,
        ).with_for_update()
    )
    if event is None:
        raise HTTPException(status_code=404, detail="Event not found in this organization")
    before = {"classification": event.classification, "review_status": event.review_status,
              "review_note": event.review_note}
    changes = payload.model_dump(exclude_none=True)
    classification = changes.get("classification", event.classification)
    review_status = changes.get("review_status", event.review_status)
    if review_status == "reviewed" and classification == "needs_review":
        raise HTTPException(status_code=422, detail="Classify the event before marking it reviewed")
    for key, value in changes.items():
        setattr(event, key, value)
    event.reviewed_by_user_id = access.user.id if review_status == "reviewed" else None
    event.reviewed_at = datetime.now(timezone.utc) if review_status == "reviewed" else None
    record_audit(
        db, organization_id=organization_id, actor_user_id=access.user.id,
        action="blockchain_event.reviewed", entity_type="blockchain_event", entity_id=event.id,
        details={"before": before, "changes": changes},
    )
    db.commit()
    db.refresh(event)
    return event


# --- Etherscan sync -------------------------------------------------------

@router.post("/wallets/{wallet_id}/sync", response_model=ImportRunRead, status_code=status.HTTP_202_ACCEPTED)
def start_sync(
    organization_id: str,
    wallet_id: str,
    access: OrgAccountant,
    db: DB,
    background: BackgroundTasks,
    settings: Annotated[EtherscanSettings, Depends(get_etherscan_settings)],
    session_factory: Annotated[Callable[[], Session], Depends(get_session_factory)],
    client_factory: Annotated[Callable[[], EtherscanClient], Depends(get_etherscan_client_factory)],
):
    if not settings.api_key:
        raise HTTPException(status_code=503, detail="Etherscan sync is not configured on this server (ETHERSCAN_API_KEY)")
    wallet = _wallet(db, organization_id, wallet_id, lock=True)
    if wallet.chain_id not in NATIVE_ASSET:
        raise HTTPException(status_code=422, detail=f"Chain {wallet.chain_id} is not supported for Etherscan sync")
    fail_stale_runs(db, wallet.id)
    active = db.scalar(
        select(ImportRun).where(ImportRun.wallet_id == wallet.id, ImportRun.status.in_(ACTIVE_STATUSES))
    )
    if active is not None:
        db.commit()
        raise HTTPException(status_code=409, detail=f"A sync is already {active.status} for this wallet (run {active.id})")
    run = ImportRun(
        id=new_id(), organization_id=organization_id, wallet_id=wallet.id, source=ETHERSCAN_SOURCE,
        status="queued", requested_by_user_id=access.user.id, stats={},
    )
    db.add(run)
    record_audit(
        db, organization_id=organization_id, actor_user_id=access.user.id,
        action="wallet.sync_requested", entity_type="wallet", entity_id=wallet.id,
        details={"import_run_id": run.id, "source": ETHERSCAN_SOURCE},
    )
    db.commit()
    db.refresh(run)
    background.add_task(run_etherscan_sync, run.id, session_factory, client_factory)
    return run


@router.get("/import-runs", response_model=list[ImportRunRead])
def list_import_runs(
    organization_id: str,
    _: OrgViewer,
    db: DB,
    wallet_id: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
):
    query = select(ImportRun).where(ImportRun.organization_id == organization_id)
    if wallet_id:
        query = query.where(ImportRun.wallet_id == wallet_id)
    return db.scalars(query.order_by(ImportRun.created_at.desc()).limit(limit)).all()


@router.get("/import-runs/{run_id}", response_model=ImportRunRead)
def get_import_run(organization_id: str, run_id: str, _: OrgViewer, db: DB):
    run = db.scalar(
        select(ImportRun).where(ImportRun.id == run_id, ImportRun.organization_id == organization_id)
    )
    if run is None:
        raise HTTPException(status_code=404, detail="Import run not found")
    return run
