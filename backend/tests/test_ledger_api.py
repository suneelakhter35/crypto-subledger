import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.main import app
from app import models  # noqa: F401

engine = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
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


def setup_org_and_accounts(client):
    org = client.post("/organizations", json={"name": "Demo Books", "functional_currency": "USD"}).json()
    cash = client.post(f"/organizations/{org['id']}/accounts", json={
        "code": "1000", "name": "Cash", "account_type": "asset"
    }).json()
    inventory = client.post(f"/organizations/{org['id']}/accounts", json={
        "code": "1200", "name": "Crypto inventory", "account_type": "asset"
    }).json()
    return org, cash, inventory


def test_create_and_post_balanced_journal_and_trial_balance(client):
    org, cash, inventory = setup_org_and_accounts(client)
    entry = client.post(f"/organizations/{org['id']}/journal-entries", json={
        "entry_number": "JE-001",
        "description": "Acquire crypto",
        "source_ref": "csv:row-1",
        "lines": [
            {"account_id": inventory["id"], "side": "debit", "amount": "100.00", "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": "100.00", "currency": "USD"}
        ]
    })
    assert entry.status_code == 201
    assert entry.json()["status"] == "draft"

    posted = client.post(f"/organizations/{org['id']}/journal-entries/{entry.json()['id']}/post")
    assert posted.status_code == 200
    assert posted.json()["status"] == "posted"

    balance = client.get(f"/organizations/{org['id']}/trial-balance").json()
    assert balance["total_debits"]["USD"] == "100.000000000000000000"
    assert balance["total_credits"]["USD"] == "100.000000000000000000"


def test_unbalanced_entry_cannot_be_posted(client):
    org, cash, inventory = setup_org_and_accounts(client)
    entry = client.post(f"/organizations/{org['id']}/journal-entries", json={
        "entry_number": "JE-002",
        "description": "Unbalanced example",
        "source_ref": "csv:row-2",
        "lines": [
            {"account_id": inventory["id"], "side": "debit", "amount": "100", "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": "99", "currency": "USD"}
        ]
    }).json()
    response = client.post(f"/organizations/{org['id']}/journal-entries/{entry['id']}/post")
    assert response.status_code == 422
    assert response.json()["detail"].startswith("Journal entry must balance")


def test_reversal_posts_equal_and_opposite_entry(client):
    org, cash, inventory = setup_org_and_accounts(client)
    entry = client.post(f"/organizations/{org['id']}/journal-entries", json={
        "entry_number": "JE-003",
        "description": "Original",
        "source_ref": "import:3",
        "lines": [
            {"account_id": inventory["id"], "side": "debit", "amount": "25", "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": "25", "currency": "USD"}
        ]
    }).json()
    client.post(f"/organizations/{org['id']}/journal-entries/{entry['id']}/post")
    reversal = client.post(f"/organizations/{org['id']}/journal-entries/{entry['id']}/reverse")
    assert reversal.status_code == 200
    assert reversal.json()["reversal_of_id"] == entry["id"]
    assert reversal.json()["status"] == "posted"
    assert [line["side"] for line in reversal.json()["lines"]] == ["credit", "debit"]
