"""PostgreSQL-only: posting and closing the same period must serialize."""
import threading
from datetime import date

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from app.accounting.periods import ensure_date_open
from app.accounting.service import post_journal_entry
from app.models import AccountingPeriod
from tests.conftest import TestingSession, engine

pytestmark = pytest.mark.skipif(engine.dialect.name != "postgresql", reason="needs PostgreSQL row locks")


def setup_period_and_draft(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    cash = client.post(f"/organizations/{oid}/accounts",
                       json={"code": "1000", "name": "Cash", "account_type": "asset"}).json()
    inv = client.post(f"/organizations/{oid}/accounts",
                      json={"code": "1200", "name": "Crypto", "account_type": "asset"}).json()
    period = client.post(f"/organizations/{oid}/periods",
                         json={"name": "Jan", "start_date": "2024-01-01", "end_date": "2024-01-31"}).json()
    draft = client.post(f"/organizations/{oid}/journal-entries", json={
        "entry_number": "JE-1", "description": "Buy", "source_ref": "t:1", "entry_date": "2024-01-10",
        "lines": [
            {"account_id": inv["id"], "side": "debit", "amount": "5", "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": "5", "currency": "USD"},
        ]}).json()
    return oid, period["id"], draft["id"]


def test_open_check_holds_a_share_lock_on_the_period(client):
    oid, period_id, _ = setup_period_and_draft(client)
    poster, closer = TestingSession(), TestingSession()
    try:
        ensure_date_open(poster, oid, date(2024, 1, 10))  # transaction left open
        with pytest.raises(OperationalError):
            closer.execute(
                select(AccountingPeriod).where(AccountingPeriod.id == period_id).with_for_update(nowait=True)
            )
        closer.rollback()
        poster.rollback()
        closer.execute(
            select(AccountingPeriod).where(AccountingPeriod.id == period_id).with_for_update(nowait=True)
        )
        closer.rollback()
    finally:
        poster.close()
        closer.close()


def test_post_waits_for_concurrent_close_then_is_rejected(client):
    oid, period_id, entry_id = setup_period_and_draft(client)
    # Simulate a close in progress: lock the period and mark it closed, not yet committed.
    # (The real close endpoint refuses while drafts exist, so this drives the race directly.)
    closer = TestingSession()
    period = closer.scalar(
        select(AccountingPeriod).where(AccountingPeriod.id == period_id).with_for_update()
    )
    period.status = "closed"
    closer.flush()

    outcome = {}

    def post():
        poster = TestingSession()
        try:
            poster.execute(text("SET lock_timeout = '10s'"))
            post_journal_entry(poster, oid, entry_id)
            outcome["result"] = "posted"
        except HTTPException as exc:
            outcome["result"] = exc.status_code
        finally:
            poster.close()

    worker = threading.Thread(target=post)
    try:
        worker.start()
        worker.join(timeout=1.0)
        assert worker.is_alive(), "post should block while the period row is locked"
        closer.commit()
        worker.join(timeout=10)
        assert outcome.get("result") == 409
    finally:
        closer.close()
        worker.join(timeout=10)
