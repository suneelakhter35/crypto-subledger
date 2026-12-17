import pytest
from sqlalchemy import delete, text, update

from app.audit import AuditImmutableError
from app.models import AuditEvent
from tests.conftest import TestingSession, auth_headers


def actions(client, oid, **params):
    response = client.get(f"/organizations/{oid}/audit-events", params=params)
    assert response.status_code == 200, response.text
    return [e["action"] for e in response.json()]


def test_changes_are_recorded_with_actor(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    me = client.get("/auth/me").json()
    cash = client.post(f"/organizations/{oid}/accounts",
                       json={"code": "1000", "name": "Cash", "account_type": "asset"}).json()
    inv = client.post(f"/organizations/{oid}/accounts",
                      json={"code": "1200", "name": "Crypto", "account_type": "asset"}).json()
    e = client.post(f"/organizations/{oid}/journal-entries", json={
        "entry_number": "JE-1", "description": "Buy", "source_ref": "t:1", "entry_date": "2024-01-05",
        "lines": [
            {"account_id": inv["id"], "side": "debit", "amount": "5", "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": "5", "currency": "USD"},
        ]}).json()
    client.post(f"/organizations/{oid}/journal-entries/{e['id']}/post")
    client.post(f"/organizations/{oid}/journal-entries/{e['id']}/reverse")
    period = client.post(f"/organizations/{oid}/periods",
                         json={"name": "Q1", "start_date": "2024-01-01", "end_date": "2024-03-31"}).json()
    client.post(f"/organizations/{oid}/periods/{period['id']}/close")
    client.post(f"/organizations/{oid}/periods/{period['id']}/reopen", json={"reason": "Audit adjustment"})
    wallet = client.post(f"/organizations/{oid}/blockchain/wallets",
                         json={"chain_id": 1, "address": "0x" + "a" * 40}).json()
    auth_headers(client, "v@example.com")
    member = client.post(f"/organizations/{oid}/members", json={"email": "v@example.com", "role": "viewer"}).json()
    client.patch(f"/organizations/{oid}/members/{member['id']}", json={"role": "accountant"})
    client.delete(f"/organizations/{oid}/members/{member['id']}")

    recorded = actions(client, oid)
    for expected in [
        "organization.created", "account.created", "journal_entry.created", "journal_entry.posted",
        "journal_entry.reversed", "period.created", "period.closed", "period.reopened",
        "wallet.added", "member.added", "member.role_changed", "member.removed",
    ]:
        assert expected in recorded, expected

    events = client.get(f"/organizations/{oid}/audit-events").json()
    assert all(ev["actor_user_id"] == me["id"] for ev in events)
    reopen = next(ev for ev in events if ev["action"] == "period.reopened")
    assert reopen["details"]["reason"] == "Audit adjustment"
    assert sorted(actions(client, oid, entity_type="journal_entry", entity_id=e["id"])) == [
        "journal_entry.created", "journal_entry.posted", "journal_entry.reversed"]
    assert actions(client, oid, entity_id=wallet["id"]) == ["wallet.added"]


def test_failed_change_leaves_no_audit_event(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    before = actions(client, oid)
    period = client.post(f"/organizations/{oid}/periods",
                         json={"name": "Q1", "start_date": "2024-01-01", "end_date": "2024-03-31"}).json()
    client.post(f"/organizations/{oid}/periods/{period['id']}/close")
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/close").status_code == 409
    after = actions(client, oid)
    assert len(after) == len(before) + 2  # created + one close, not two


def test_audit_log_is_tenant_scoped_and_hidden_from_viewers(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    auth_headers(client, "v@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "v@example.com", "role": "viewer"})
    viewer = auth_headers(client, "v@example.com")
    assert client.get(f"/organizations/{oid}/audit-events", headers=viewer).status_code == 403
    outsider = auth_headers(client, "o@example.com")
    assert client.get(f"/organizations/{oid}/audit-events", headers=outsider).status_code == 404


def test_audit_events_cannot_be_changed(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    with TestingSession() as db:
        ev = db.query(AuditEvent).filter_by(organization_id=oid).first()
        ev.action = "tampered"
        with pytest.raises(AuditImmutableError):
            db.flush()
        db.rollback()
        with pytest.raises(AuditImmutableError):
            db.execute(update(AuditEvent).values(action="tampered"))
        with pytest.raises(AuditImmutableError):
            db.execute(delete(AuditEvent))
        # Raw SQL bypasses the ORM guards but hits the database trigger.
        with pytest.raises(Exception, match="append-only"):
            db.execute(text("UPDATE audit_events SET action = 'tampered'"))
        db.rollback()
        with pytest.raises(Exception, match="append-only"):
            db.execute(text("DELETE FROM audit_events"))
        db.rollback()
    assert actions(client, oid) == ["organization.created"]
