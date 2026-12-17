"""Idempotent insertion of normalized blockchain events, shared by the batch API and syncs."""
from dataclasses import dataclass, field
from datetime import timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import BlockchainTransaction, BlockchainWallet
from app.schemas import TOKEN_TX_TYPES, BlockchainEventCreate


def event_key(event: BlockchainEventCreate) -> str:
    if event.tx_type in TOKEN_TX_TYPES:
        discriminator = (
            f"log:{event.log_index}" if event.log_index is not None else f"src:{event.source_event_id}"
        )
    elif event.tx_type == "internal":
        discriminator = f"trace:{event.trace_index}"
    else:
        discriminator = "transaction"
    return f"{event.tx_hash}:{event.tx_type}:{discriminator}"


@dataclass
class IngestResult:
    inserted: int = 0
    duplicates: int = 0
    created: list[BlockchainTransaction] = field(default_factory=list)


def ingest_events(
    db: Session,
    wallet: BlockchainWallet,
    source: str,
    events: list[tuple[BlockchainEventCreate, str | None]],
    import_run_id: str | None = None,
) -> IngestResult:
    """Add events not already stored for this wallet. Does not commit.

    `events` pairs each event with the id of the raw source record it came from, if any.
    A concurrent insert of the same event surfaces as IntegrityError at commit.
    """
    result = IngestResult()
    keys = [event_key(e) for e, _ in events]
    existing = set()
    for start in range(0, len(keys), 500):
        existing.update(db.scalars(
            select(BlockchainTransaction.event_key).where(
                BlockchainTransaction.wallet_id == wallet.id,
                BlockchainTransaction.event_key.in_(keys[start:start + 500]),
            )
        ))
    for (event, raw_record_id), key in zip(events, keys):
        if key in existing:
            result.duplicates += 1
            continue
        existing.add(key)
        data = event.model_dump()
        if data["block_timestamp"].tzinfo is None:
            data["block_timestamp"] = data["block_timestamp"].replace(tzinfo=timezone.utc)
        record = BlockchainTransaction(
            organization_id=wallet.organization_id,
            wallet_id=wallet.id,
            event_key=key,
            chain_id=wallet.chain_id,
            source=source,
            classification="needs_review",
            review_status="unreviewed",
            raw_record_id=raw_record_id,
            import_run_id=import_run_id,
            **data,
        )
        db.add(record)
        result.created.append(record)
        result.inserted += 1
    return result
