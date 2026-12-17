from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.auth.dependencies import OrgAccountant, OrgViewer
from app.db import get_db
from app.models import BlockchainTransaction, BlockchainWallet, new_id
from app.schemas import (
    BlockchainBatchCreate, BlockchainBatchResult, BlockchainEventRead,
    WalletCreate, WalletRead,
)

router = APIRouter(prefix="/organizations/{organization_id}/blockchain", tags=["blockchain"])


@router.post("/wallets", response_model=WalletRead, status_code=status.HTTP_201_CREATED)
def add_wallet(
    organization_id: str, payload: WalletCreate, access: OrgAccountant, db: Session = Depends(get_db)
):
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
def list_wallets(organization_id: str, _: OrgViewer, db: Session = Depends(get_db)):
    return db.scalars(
        select(BlockchainWallet)
        .where(BlockchainWallet.organization_id == organization_id)
        .order_by(BlockchainWallet.created_at)
    ).all()


@router.post("/wallets/{wallet_id}/events", response_model=BlockchainBatchResult)
def import_events(
    organization_id: str,
    wallet_id: str,
    payload: BlockchainBatchCreate,
    access: OrgAccountant,
    db: Session = Depends(get_db),
):
    wallet = db.scalar(
        select(BlockchainWallet).where(
            BlockchainWallet.id == wallet_id,
            BlockchainWallet.organization_id == organization_id,
        )
    )
    if wallet is None:
        raise HTTPException(status_code=404, detail="Wallet not found in this organization")

    inserted = 0
    duplicates = 0
    created = []
    seen_in_batch: set[str] = set()

    for event in payload.events:
        data = event.model_dump()
        timestamp = data["block_timestamp"]
        if timestamp.tzinfo is None:
            data["block_timestamp"] = timestamp.replace(tzinfo=timezone.utc)

        if data["tx_type"] in {"erc20", "erc721", "erc1155"}:
            discriminator = f'log:{data["log_index"]}'
        elif data["tx_type"] == "internal":
            discriminator = f'trace:{data["trace_index"]}'
        else:
            discriminator = "transaction"

        event_key = f'{data["tx_hash"]}:{data["tx_type"]}:{discriminator}'
        if event_key in seen_in_batch:
            duplicates += 1
            continue
        seen_in_batch.add(event_key)

        existing = db.scalar(
            select(BlockchainTransaction.id).where(
                BlockchainTransaction.wallet_id == wallet.id,
                BlockchainTransaction.event_key == event_key,
            )
        )
        if existing is not None:
            duplicates += 1
            continue

        record = BlockchainTransaction(
            organization_id=organization_id,
            wallet_id=wallet.id,
            event_key=event_key,
            chain_id=wallet.chain_id,
            source=payload.source,
            classification="needs_review",
            review_status="unreviewed",
            **data,
        )
        db.add(record)
        created.append(record)
        inserted += 1

    if inserted:
        record_audit(
            db, organization_id=organization_id, actor_user_id=access.user.id,
            action="wallet.events_imported", entity_type="wallet", entity_id=wallet.id,
            details={"source": payload.source, "received": len(payload.events),
                     "inserted": inserted, "duplicates": duplicates},
        )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Another import inserted one or more events concurrently. Retry the batch; existing events will be skipped.",
        )

    for record in created:
        db.refresh(record)
    return BlockchainBatchResult(
        wallet_id=wallet.id,
        received=len(payload.events),
        inserted=inserted,
        duplicates=duplicates,
        events=created,
    )


@router.get("/wallets/{wallet_id}/events", response_model=list[BlockchainEventRead])
def list_events(
    organization_id: str,
    wallet_id: str,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    *,
    _: OrgViewer,
    db: Session = Depends(get_db),
):
    wallet = db.scalar(
        select(BlockchainWallet).where(
            BlockchainWallet.id == wallet_id,
            BlockchainWallet.organization_id == organization_id,
        )
    )
    if wallet is None:
        raise HTTPException(status_code=404, detail="Wallet not found in this organization")
    return db.scalars(
        select(BlockchainTransaction)
        .where(
            BlockchainTransaction.organization_id == organization_id,
            BlockchainTransaction.wallet_id == wallet_id,
        )
        .order_by(BlockchainTransaction.block_number.desc(), BlockchainTransaction.tx_hash)
        .limit(limit)
        .offset(offset)
    ).all()
