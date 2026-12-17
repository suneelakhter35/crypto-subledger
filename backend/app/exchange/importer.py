"""Import one exchange CSV file into raw records and canonical exchange events.

The whole file is imported in one transaction: it either lands completely or not at all.
"""
import hashlib
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.blockchain.etherscan import payload_sha256
from app.exchange.csv_formats import parse_csv
from app.models import ExchangeAccount, ExchangeEvent, ImportRun, RawSourceRecord, new_id

SOURCE = "csv_upload"


def import_csv(
    db: Session, account: ExchangeAccount, content: bytes, filename: str | None, actor_user_id: str
) -> ImportRun:
    """Parse and stage the import. Raises CsvFormatError for an unusable file. Does not commit."""
    parsed = parse_csv(content, account.exchange)
    now = datetime.now(timezone.utc)
    run = ImportRun(
        id=new_id(), organization_id=account.organization_id, exchange_account_id=account.id,
        source=SOURCE, status="running", requested_by_user_id=actor_user_id, stats={}, started_at=now,
    )
    db.add(run)
    db.flush()

    record_type = parsed.format.name
    digests = [payload_sha256(r.payload) for r in parsed.rows]
    raw_ids: dict[tuple[str, str], str] = {}
    unique_digests = list(set(digests))
    for start in range(0, len(unique_digests), 500):
        for raw in db.scalars(select(RawSourceRecord).where(
            RawSourceRecord.exchange_account_id == account.id,
            RawSourceRecord.source == SOURCE,
            RawSourceRecord.record_type == record_type,
            RawSourceRecord.payload_sha256.in_(unique_digests[start:start + 500]),
        )):
            raw_ids[(raw.external_key, raw.payload_sha256)] = raw.id

    keys = [f"{record_type}:{r.row_key}:{leg.leg}" for r in parsed.rows for leg in r.legs]
    existing_keys: set[str] = set()
    for start in range(0, len(keys), 500):
        existing_keys.update(db.scalars(select(ExchangeEvent.event_key).where(
            ExchangeEvent.account_id == account.id, ExchangeEvent.event_key.in_(keys[start:start + 500])
        )))

    stats = {"file_name": filename, "file_sha256": hashlib.sha256(content).hexdigest(),
             "bytes": len(content), "format": record_type, "rows": len(parsed.rows),
             "raw_new": 0, "inserted": 0, "duplicates": 0, "rejected": 0, "rejected_samples": []}
    pending: list[ExchangeEvent] = []
    for row, digest in zip(parsed.rows, digests):
        raw_id = raw_ids.get((row.row_key, digest))
        if raw_id is None:
            raw = RawSourceRecord(
                id=new_id(), organization_id=account.organization_id, exchange_account_id=account.id,
                import_run_id=run.id, source=SOURCE, record_type=record_type, external_key=row.row_key,
                payload=row.payload, payload_sha256=digest,
            )
            db.add(raw)
            raw_id = raw_ids[(row.row_key, digest)] = raw.id
            stats["raw_new"] += 1
        if row.error:
            stats["rejected"] += 1
            if len(stats["rejected_samples"]) < 20:
                stats["rejected_samples"].append(f"line {row.line}: {row.error}")
            continue
        for leg in row.legs:
            key = f"{record_type}:{row.row_key}:{leg.leg}"
            if key in existing_keys:
                stats["duplicates"] += 1
                continue
            existing_keys.add(key)
            pending.append(ExchangeEvent(
                organization_id=account.organization_id, account_id=account.id, event_key=key,
                occurred_at=row.occurred_at, event_type=leg.event_type, direction=leg.direction,
                asset=leg.asset, source_asset=leg.source_asset, amount=leg.amount, price=leg.price,
                price_currency=leg.price_currency, fee_amount=leg.fee_amount, fee_asset=leg.fee_asset,
                external_id=row.external_id, group_ref=row.group_ref, source_type=(row.source_type or "")[:64],
                description=(row.description or None) and row.description[:500],
                raw_record_id=raw_id, import_run_id=run.id,
            ))
            stats["inserted"] += 1

    db.flush()  # raw records must exist before events reference them
    db.add_all(pending)
    run.stats = stats
    run.status = "succeeded"
    run.finished_at = datetime.now(timezone.utc)
    record_audit(
        db, organization_id=account.organization_id, actor_user_id=actor_user_id,
        action="exchange_account.csv_imported", entity_type="exchange_account", entity_id=account.id,
        details={"import_run_id": run.id, **{k: v for k, v in stats.items() if k != "rejected_samples"}},
    )
    return run
