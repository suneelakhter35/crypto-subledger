"""Background Etherscan sync of one wallet, resumable and idempotent."""
import logging
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.auth.security import as_utc
from app.blockchain.etherscan import (
    ACTIONS, EtherscanClient, EtherscanError, normalize_page, payload_sha256,
)
from app.blockchain.ingest import ingest_events
from app.models import BlockchainWallet, ImportRun, RawSourceRecord

log = logging.getLogger(__name__)
SOURCE = "etherscan_api"
STALE_AFTER = timedelta(minutes=30)
ACTIVE_STATUSES = ("queued", "running")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def fail_stale_runs(db: Session, wallet_id: str) -> None:
    """Mark runs that have not progressed for STALE_AFTER as failed (e.g. after a restart)."""
    cutoff = _now() - STALE_AFTER
    for run in db.scalars(
        select(ImportRun).where(ImportRun.wallet_id == wallet_id, ImportRun.status.in_(ACTIVE_STATUSES))
    ):
        last = as_utc(run.started_at or run.created_at)
        heartbeat = run.stats.get("updated_at")
        if heartbeat:
            last = max(last, datetime.fromisoformat(heartbeat))
        if last < cutoff:
            run.status = "failed"
            run.error = "Abandoned: no progress for 30 minutes (server restart or crash)"
            run.finished_at = _now()
    db.flush()


def _store_page(db: Session, run: ImportRun, wallet: BlockchainWallet, action: str, rows: list[dict]) -> dict:
    normalized = normalize_page(action, rows, wallet.address, wallet.chain_id)
    hashes = [payload_sha256(n.payload) for n in normalized]
    existing = {
        (r.record_type, r.external_key, r.payload_sha256): r.id
        for r in db.scalars(
            select(RawSourceRecord).where(
                RawSourceRecord.wallet_id == wallet.id,
                RawSourceRecord.source == SOURCE,
                RawSourceRecord.record_type == action,
                RawSourceRecord.payload_sha256.in_(set(hashes)),
            )
        )
    }
    events, rejected, errors, new_raw = [], 0, [], 0
    for item, digest in zip(normalized, hashes):
        identity = (action, item.external_key, digest)
        raw_id = existing.get(identity)
        if raw_id is None:
            raw = RawSourceRecord(
                organization_id=wallet.organization_id, wallet_id=wallet.id, import_run_id=run.id,
                source=SOURCE, record_type=action, external_key=item.external_key,
                payload=item.payload, payload_sha256=digest,
            )
            db.add(raw)
            db.flush()
            raw_id = existing[identity] = raw.id
            new_raw += 1
        if item.event is None:
            rejected += 1
            errors.append(f"{item.external_key}: {item.error}")
        else:
            events.append((item.event, raw_id))
    result = ingest_events(db, wallet, SOURCE, events, import_run_id=run.id)
    return {
        "rows": len(rows), "raw_new": new_raw, "inserted": result.inserted,
        "duplicates": result.duplicates, "rejected": rejected, "errors": errors,
    }


def _bump(stats: dict, action: str, page_stats: dict) -> dict:
    stats = {**stats}
    per = {**stats.get(action, {})}
    for key in ("rows", "raw_new", "inserted", "duplicates", "rejected"):
        per[key] = per.get(key, 0) + page_stats[key]
    per["pages"] = per.get("pages", 0) + 1
    stats[action] = per
    sample = (stats.get("rejected_samples") or []) + page_stats["errors"]
    stats["rejected_samples"] = sample[:20]
    stats["updated_at"] = _now().isoformat()
    return stats


def run_etherscan_sync(
    run_id: str,
    session_factory: Callable[[], Session],
    client_factory: Callable[[], EtherscanClient],
) -> None:
    db = session_factory()
    client = None
    try:
        run = db.get(ImportRun, run_id)
        if run is None or run.status != "queued":
            return
        run.status, run.started_at = "running", _now()
        db.commit()
        wallet = db.get(BlockchainWallet, run.wallet_id)
        client = client_factory()

        for action in ACTIONS:
            start = int((wallet.sync_cursors or {}).get(action, 0))
            for rows in client.pages(wallet.chain_id, action, wallet.address, start):
                for attempt in range(2):
                    try:
                        page_stats = _store_page(db, run, wallet, action, rows)
                        cursors = dict(wallet.sync_cursors or {})
                        cursors[action] = max(int(cursors.get(action, 0)), int(rows[-1]["blockNumber"]))
                        wallet.sync_cursors = cursors
                        run.stats = _bump(run.stats or {}, action, page_stats)
                        db.commit()
                        break
                    except IntegrityError:
                        # A concurrent import inserted some of these rows; retry skips them.
                        db.rollback()
                        if attempt:
                            raise

        run = db.get(ImportRun, run_id)
        run.status, run.finished_at = "succeeded", _now()
        totals = {k: sum(run.stats.get(a, {}).get(k, 0) for a in ACTIONS)
                  for k in ("inserted", "duplicates", "rejected")}
        record_audit(
            db, organization_id=run.organization_id, actor_user_id=run.requested_by_user_id,
            action="wallet.sync_completed", entity_type="wallet", entity_id=run.wallet_id,
            details={"import_run_id": run.id, **totals},
        )
        db.commit()
    except Exception as exc:  # noqa: BLE001 - every failure must be recorded on the run
        db.rollback()
        if not isinstance(exc, EtherscanError):
            log.exception("Etherscan sync %s failed", run_id)
        run = db.get(ImportRun, run_id)
        if run is not None:
            run.status, run.finished_at = "failed", _now()
            run.error = (str(exc) if isinstance(exc, EtherscanError) else f"Internal error: {type(exc).__name__}")[:1000]
            record_audit(
                db, organization_id=run.organization_id, actor_user_id=run.requested_by_user_id,
                action="wallet.sync_failed", entity_type="wallet", entity_id=run.wallet_id,
                details={"import_run_id": run.id, "error": run.error},
            )
            db.commit()
    finally:
        if client is not None:
            client.close()
        db.close()
