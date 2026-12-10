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
        try: yield db
        finally: db.close()
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client: yield test_client
    app.dependency_overrides.clear()
    Base.metadata.drop_all(engine)

def setup_wallet(client):
    org = client.post("/organizations", json={"name": "Test books"}).json()
    wallet = client.post(f"/organizations/{org['id']}/blockchain/wallets", json={"chain_id": 1, "address": "0x" + "a" * 40, "label": "Main wallet"})
    assert wallet.status_code == 201
    return org, wallet.json()

def event(hash_char="1", log_index=0):
    return {"tx_hash": "0x" + hash_char * 64, "tx_type": "erc20", "log_index": log_index, "block_number": 19000000, "block_timestamp": "2024-01-01T12:00:00Z", "from_address": "0x" + "b" * 40, "to_address": "0x" + "a" * 40, "asset_symbol": "USDC", "asset_contract": "0x" + "c" * 40, "amount": "12.345678", "fee_amount": "0.0004", "fee_asset": "ETH", "raw_data": {"fixture": True}}

def test_import_is_idempotent_and_preserves_raw_payload(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    payload = {"source": "etherscan_api", "events": [event()]}
    first = client.post(url, json=payload)
    assert first.status_code == 200 and first.json()["inserted"] == 1
    second = client.post(url, json=payload)
    assert second.status_code == 200 and second.json()["inserted"] == 0 and second.json()["duplicates"] == 1
    listed = client.get(url).json()
    assert len(listed) == 1 and listed[0]["classification"] == "needs_review"

def test_distinct_token_logs_in_same_tx_are_retained(client):
    org, wallet = setup_wallet(client)
    url = f"/organizations/{org['id']}/blockchain/wallets/{wallet['id']}/events"
    response = client.post(url, json={"source": "etherscan_csv", "events": [event(log_index=1), event(log_index=2)]})
    assert response.status_code == 200 and response.json()["inserted"] == 2

def test_wallet_cannot_be_read_from_another_organization(client):
    org, wallet = setup_wallet(client)
    other = client.post("/organizations", json={"name": "Other books"}).json()
    response = client.get(f"/organizations/{other['id']}/blockchain/wallets/{wallet['id']}/events")
    assert response.status_code == 404
