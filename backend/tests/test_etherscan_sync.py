from decimal import Decimal

import httpx
import pytest

from app.blockchain.deps import get_etherscan_client_factory, get_etherscan_settings, get_session_factory
from app.blockchain.etherscan import EtherscanClient, EtherscanSettings
from app.main import app
from app.models import ImportRun, RawSourceRecord
from tests.conftest import TestingSession, auth_headers, engine

EXACT_DECIMALS = engine.dialect.name != "sqlite"  # SQLite stores Numeric as a float


def same_amount(actual, expected: str) -> bool:
    actual, expected = Decimal(str(actual)), Decimal(expected)
    if EXACT_DECIMALS:
        return actual == expected
    return abs(actual - expected) < Decimal("1e-15")

WALLET = "0x" + "a" * 40
OTHER = "0x" + "b" * 40
TOKEN = "0x" + "c" * 40


def h(n: int) -> str:
    return "0x" + f"{n:064x}"


def normal(n, block, frm=OTHER, to=WALLET, value="1000000000000000000", is_error="0", gas_used="21000",
           gas_price="1000000000"):
    return {"blockNumber": str(block), "timeStamp": str(1_700_000_000 + block), "hash": h(n), "from": frm,
            "to": to, "value": value, "gasUsed": gas_used, "gasPrice": gas_price, "isError": is_error,
            "confirmations": "10"}


def internal(n, block, trace="0", value="500000000000000000"):
    return {"blockNumber": str(block), "timeStamp": str(1_700_000_000 + block), "hash": h(n), "from": OTHER,
            "to": WALLET, "value": value, "traceId": trace, "type": "call", "isError": "0", "errCode": ""}


def token(n, block, value="2500000", decimals="6", symbol="USDC", frm=OTHER, to=WALLET):
    return {"blockNumber": str(block), "timeStamp": str(1_700_000_000 + block), "hash": h(n), "from": frm,
            "to": to, "contractAddress": TOKEN, "value": value, "tokenName": symbol, "tokenSymbol": symbol,
            "tokenDecimal": decimals, "confirmations": "10"}


class FakeEtherscan:
    """Implements startblock/page/offset/sort=asc like the real account endpoints."""

    def __init__(self):
        self.rows = {"txlist": [], "txlistinternal": [], "tokentx": []}
        self.calls = []
        self.errors = []  # queued (action, response dict or status code)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        p = dict(request.url.params)
        action = p["action"]
        self.calls.append((action, int(p["startblock"]), int(p["page"])))
        for i, (err_action, response) in enumerate(self.errors):
            if err_action in (action, "*"):
                self.errors.pop(i)
                if isinstance(response, int):
                    return httpx.Response(response)
                return httpx.Response(200, json=response)
        assert p["apikey"] == "test-key" and p["chainid"] == "1" and p["sort"] == "asc"
        start, page, offset = int(p["startblock"]), int(p["page"]), int(p["offset"])
        if page * offset > 10_000:
            return httpx.Response(200, json={"status": "0", "message": "NOTOK",
                                             "result": "Result window is too large"})
        rows = [r for r in self.rows[action] if int(r["blockNumber"]) >= start]
        rows.sort(key=lambda r: int(r["blockNumber"]))
        chunk = rows[(page - 1) * offset: page * offset]
        if not chunk:
            return httpx.Response(200, json={"status": "0", "message": "No transactions found", "result": []})
        return httpx.Response(200, json={"status": "1", "message": "OK", "result": chunk})


@pytest.fixture()
def fake():
    return FakeEtherscan()


@pytest.fixture()
def configured(client, fake):
    settings = EtherscanSettings(api_key="test-key", base_url="https://etherscan.test/v2/api",
                                 page_size=3, min_interval=0, max_retries=2)
    app.dependency_overrides[get_etherscan_settings] = lambda: settings
    app.dependency_overrides[get_session_factory] = lambda: TestingSession
    app.dependency_overrides[get_etherscan_client_factory] = lambda: (
        lambda: EtherscanClient(settings, http=httpx.Client(transport=httpx.MockTransport(fake)),
                                sleep=lambda _: None)
    )
    return client


def setup_wallet(client, chain_id=1):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    wallet = client.post(f"/organizations/{oid}/blockchain/wallets",
                         json={"chain_id": chain_id, "address": WALLET.upper().replace("0X", "0x")}).json()
    return oid, wallet["id"]


def sync(client, oid, wid):
    response = client.post(f"/organizations/{oid}/blockchain/wallets/{wid}/sync")
    assert response.status_code == 202, response.text
    run = client.get(f"/organizations/{oid}/blockchain/import-runs/{response.json()['id']}").json()
    return run


def events(client, oid, wid, **params):
    return client.get(f"/organizations/{oid}/blockchain/wallets/{wid}/events",
                      params={"limit": 500, **params}).json()


def test_full_sync_normalizes_all_three_feeds(configured, fake):
    client = configured
    fake.rows["txlist"] = [
        normal(1, 100),                                            # incoming 1 ETH, no fee
        normal(2, 101, frm=WALLET, to=OTHER, value="0"),           # outgoing contract call: fee only
        normal(3, 102, frm=WALLET, to=OTHER, is_error="1"),        # failed: no value moved, fee paid
    ]
    fake.rows["txlistinternal"] = [internal(4, 103)]
    fake.rows["tokentx"] = [token(5, 104)]
    oid, wid = setup_wallet(client)

    run = sync(client, oid, wid)
    assert run["status"] == "succeeded", run
    assert run["stats"]["txlist"]["inserted"] == 3
    assert run["stats"]["txlistinternal"]["inserted"] == 1
    assert run["stats"]["tokentx"]["inserted"] == 1

    by_hash = {(e["tx_hash"], e["tx_type"]): e for e in events(client, oid, wid)}
    incoming = by_hash[(h(1), "normal")]
    assert same_amount(incoming["amount"], "1") and incoming["fee_amount"] is None
    call = by_hash[(h(2), "normal")]
    assert same_amount(call["amount"], "0") and same_amount(call["fee_amount"], "0.000021")
    assert call["fee_asset"] == "ETH"
    failed = by_hash[(h(3), "normal")]
    assert same_amount(failed["amount"], "0") and same_amount(failed["fee_amount"], "0.000021")
    assert by_hash[(h(4), "internal")]["trace_index"] == "0"
    usdc = by_hash[(h(5), "erc20")]
    assert same_amount(usdc["amount"], "2.5") and usdc["asset_contract"] == TOKEN
    assert usdc["source_event_id"] and usdc["log_index"] is None
    assert all(e["raw_record_id"] and e["import_run_id"] == run["id"] for e in by_hash.values())
    assert all(e["classification"] == "needs_review" for e in by_hash.values())

    with TestingSession() as db:
        raw = db.query(RawSourceRecord).filter_by(wallet_id=wid).all()
        assert len(raw) == 5
        assert all("confirmations" not in r.payload for r in raw)

    actions = [e["action"] for e in client.get(f"/organizations/{oid}/audit-events").json()]
    assert "wallet.sync_requested" in actions and "wallet.sync_completed" in actions


def test_block_cursor_pages_past_window_and_boundary_blocks(configured, fake):
    client = configured
    # page_size=3: blocks 10,10,11 | 11,11,12 ... boundary blocks split across pages.
    blocks = [10, 10, 11, 11, 11, 12, 13, 13, 14, 15]
    fake.rows["txlist"] = [normal(i, b) for i, b in enumerate(blocks, start=1)]
    oid, wid = setup_wallet(client)
    run = sync(client, oid, wid)
    assert run["status"] == "succeeded", run
    stored = events(client, oid, wid)
    assert len(stored) == len(blocks)
    assert len({e["tx_hash"] for e in stored}) == len(blocks)
    starts = [s for a, s, _ in fake.calls if a == "txlist"]
    assert starts == sorted(starts) and starts[-1] == 14  # last page (blocks 14-15) is short


def test_single_block_larger_than_page_pages_within_block(configured, fake):
    client = configured
    fake.rows["txlist"] = [normal(i, 50) for i in range(1, 8)]  # 7 rows in one block, pages of 3
    oid, wid = setup_wallet(client)
    run = sync(client, oid, wid)
    assert run["status"] == "succeeded", run
    assert len(events(client, oid, wid)) == 7
    assert [(s, p) for a, s, p in fake.calls if a == "txlist"][:3] == [(0, 1), (50, 1), (50, 2)]


def test_resync_is_idempotent_and_resumes_from_cursor(configured, fake):
    client = configured
    fake.rows["txlist"] = [normal(1, 100), normal(2, 200)]
    fake.rows["tokentx"] = [token(3, 150)]
    oid, wid = setup_wallet(client)
    sync(client, oid, wid)
    for r in fake.rows["txlist"] + fake.rows["tokentx"]:
        r["confirmations"] = "99"  # volatile field changes between fetches
    fake.rows["txlist"].append(normal(4, 300))
    fake.calls.clear()

    run = sync(client, oid, wid)
    assert run["status"] == "succeeded", run
    assert run["stats"]["txlist"]["inserted"] == 1
    assert run["stats"]["txlist"]["duplicates"] == 1  # block 200 re-fetched at the cursor
    assert run["stats"]["txlist"]["raw_new"] == 1
    assert run["stats"]["tokentx"]["inserted"] == 0
    assert ("txlist", 200, 1) in fake.calls and ("tokentx", 150, 1) in fake.calls
    assert len(events(client, oid, wid)) == 4


def test_identical_token_transfers_in_one_tx_are_both_kept(configured, fake):
    client = configured
    fake.rows["tokentx"] = [token(7, 60), token(7, 60), token(7, 60, value="1")]
    oid, wid = setup_wallet(client)
    sync(client, oid, wid)
    assert len(events(client, oid, wid)) == 3
    assert sync(client, oid, wid)["stats"]["tokentx"]["inserted"] == 0


def test_invalid_rows_are_rejected_but_raw_payload_is_kept(configured, fake):
    client = configured
    fake.rows["tokentx"] = [
        token(1, 10, value="1" + "0" * 40, decimals="18", symbol="SPAM"),  # 10^22 tokens: out of range
        token(2, 11, value="abc"),
        token(3, 12),
    ]
    oid, wid = setup_wallet(client)
    run = sync(client, oid, wid)
    assert run["status"] == "succeeded"
    assert run["stats"]["tokentx"]["rejected"] == 2 and run["stats"]["tokentx"]["inserted"] == 1
    assert len(run["stats"]["rejected_samples"]) == 2
    with TestingSession() as db:
        assert db.query(RawSourceRecord).filter_by(wallet_id=wid).count() == 3


def test_provider_error_fails_run_but_keeps_committed_progress(configured, fake):
    client = configured
    fake.rows["txlist"] = [normal(1, 100)]
    fake.rows["tokentx"] = [token(2, 120)]
    fake.errors.append(("tokentx", {"status": "0", "message": "NOTOK", "result": "Invalid API Key"}))
    oid, wid = setup_wallet(client)
    run = sync(client, oid, wid)
    assert run["status"] == "failed" and "Invalid API Key" in run["error"]
    assert len(events(client, oid, wid)) == 1
    actions = [e["action"] for e in client.get(f"/organizations/{oid}/audit-events").json()]
    assert "wallet.sync_failed" in actions

    retry = sync(client, oid, wid)
    assert retry["status"] == "succeeded"
    assert retry["stats"]["txlist"]["inserted"] == 0 and retry["stats"]["tokentx"]["inserted"] == 1


def test_rate_limits_and_server_errors_are_retried(configured, fake):
    client = configured
    fake.rows["txlist"] = [normal(1, 100)]
    fake.errors += [
        ("txlist", {"status": "0", "message": "NOTOK", "result": "Max rate limit reached"}),
        ("txlist", 502),
    ]
    oid, wid = setup_wallet(client)
    run = sync(client, oid, wid)
    assert run["status"] == "succeeded" and run["stats"]["txlist"]["inserted"] == 1


def test_sync_preconditions(configured, fake):
    client = configured
    oid, wid = setup_wallet(client)
    unsupported = client.post(f"/organizations/{oid}/blockchain/wallets",
                              json={"chain_id": 999, "address": "0x" + "d" * 40}).json()
    assert client.post(f"/organizations/{oid}/blockchain/wallets/{unsupported['id']}/sync").status_code == 422

    with TestingSession() as db:
        db.add(ImportRun(organization_id=oid, wallet_id=wid, source="etherscan_api", status="running", stats={}))
        db.commit()
    assert client.post(f"/organizations/{oid}/blockchain/wallets/{wid}/sync").status_code == 409

    auth_headers(client, "v@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "v@example.com", "role": "viewer"})
    viewer = auth_headers(client, "v@example.com")
    assert client.post(f"/organizations/{oid}/blockchain/wallets/{wid}/sync", headers=viewer).status_code == 403
    assert client.get(f"/organizations/{oid}/blockchain/import-runs", headers=viewer).status_code == 200
    outsider = auth_headers(client, "o@example.com")
    assert client.get(f"/organizations/{oid}/blockchain/import-runs", headers=outsider).status_code == 404


def test_stale_running_run_does_not_block_forever(configured, fake):
    client = configured
    oid, wid = setup_wallet(client)
    from datetime import datetime, timedelta, timezone
    with TestingSession() as db:
        stale = ImportRun(organization_id=oid, wallet_id=wid, source="etherscan_api", status="running",
                          stats={}, started_at=datetime.now(timezone.utc) - timedelta(hours=2))
        db.add(stale)
        db.commit()
        stale_id = stale.id
    assert sync(client, oid, wid)["status"] == "succeeded"
    old = client.get(f"/organizations/{oid}/blockchain/import-runs/{stale_id}").json()
    assert old["status"] == "failed" and "Abandoned" in old["error"]


def test_sync_needs_server_api_key(client):
    app.dependency_overrides[get_etherscan_settings] = lambda: EtherscanSettings(api_key=None)
    oid, wid = setup_wallet(client)
    response = client.post(f"/organizations/{oid}/blockchain/wallets/{wid}/sync")
    assert response.status_code == 503
