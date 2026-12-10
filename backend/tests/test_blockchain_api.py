import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.main import app
from app import models  # noqa: F401

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


@pytest.fixture()
def client():
    Base.metadata.create_all(engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()
    Base.metadata.drop_all(engine)


def setup_wallet(client):
    org = client.post("/organizations", json={"name": "Test books"}).json()
    wallet = client.post(
        f"/organizations/{org['id']}/blockchain/wallets",
        json={"chain_id": 1, "address": "0x" + "a" * 40, "label": "Main wallet"},
    )
    assert wallet.status_code == 201
    return org, wallet.json()


def event(hash_char="1", log_index=0):
    return {
        "tx_hash": "0x" + hash_char * 64,
        "tx_type": "erc20",
        "log_index": log_index,
        "block_number": 19000000,
        "block_timestamp": "2024-01-01T12:00:00Z",
        "from_address": "0x" + "b" * 40,
        "to_address": "0x" + "a" * 40,
        "asset_symbol": "USDC",
        "asset_contract": "0x" + "c" * 40,
        "amount": "12.345678",
        "fee_amount": "0.0004",
        "fee_asset": "ETH",
        "raw_data": {"fixture": True},
    }


def test_import_is_idempotent_and_preserves_raw_payload(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    payload = {"source": "etherscan_api", "events": [event()]}
    first = client.post(url, json=payload)
    assert first.status_code == 200 and first.json()["inserted"] == 1
    second = client.post(url, json=payload)
    assert second.status_code == 200 and second.json()["inserted"] == 0
    assert second.json()["duplicates"] == 1
    listed = client.get(url).json()
    assert len(listed) == 1 and listed[0]["classification"] == "needs_review"


def test_distinct_token_logs_in_same_tx_are_retained(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    response = client.post(
        url,
        json={"source": "etherscan_csv", "events": [event(log_index=1), event(log_index=2)]},
    )
    assert response.status_code == 200 and response.json()["inserted"] == 2


def test_internal_transfers_use_trace_index_identity(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    base = event()
    base.update({"tx_type": "internal", "log_index": None, "trace_index": "0"})
    second = {**base, "trace_index": "1", "to_address": "0x" + "d" * 40}
    response = client.post(url, json={"source": "etherscan_api", "events": [base, second]})
    assert response.status_code == 200
    assert response.json()["inserted"] == 2


def test_duplicate_events_inside_one_batch_are_skipped(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    duplicate = event()
    response = client.post(url, json={"source": "etherscan_api", "events": [duplicate, duplicate]})
    assert response.status_code == 200
    assert response.json()["inserted"] == 1
    assert response.json()["duplicates"] == 1
    assert len(client.get(url).json()) == 1


def test_log_events_require_log_index_and_internal_events_require_trace_index(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    missing_log = event()
    missing_log["log_index"] = None
    response = client.post(url, json={"source": "etherscan_api", "events": [missing_log]})
    assert response.status_code == 422
    missing_trace = event()
    missing_trace.update({"tx_type": "internal", "log_index": None})
    response = client.post(url, json={"source": "etherscan_api", "events": [missing_trace]})
    assert response.status_code == 422


def test_wallet_cannot_be_read_from_another_organization(client):
    org, wallet = setup_wallet(client)
    other = client.post("/organizations", json={"name": "Other books"}).json()
    response = client.get(f"/organizations/{other['id']}/blockchain/wallets/{wallet['id']}/events")
    assert response.status_code == 404
