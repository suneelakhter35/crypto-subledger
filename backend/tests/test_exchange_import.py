from decimal import Decimal

from tests.conftest import auth_headers, engine

EXACT = engine.dialect.name != "sqlite"  # SQLite stores Numeric as a float


def amt(value, expected: str) -> bool:
    if value is None:
        return False
    a, e = Decimal(str(value)), Decimal(expected)
    return a == e if EXACT else abs(a - e) < Decimal("1e-12")


COINBASE = """Transactions
User,Example Person,
ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes
cb-1,2024-01-05 10:00:00 UTC,Buy,BTC,0.01,USD,"$45,000.00",$450.00,$455.00,$5.00,Bought 0.01 BTC
cb-2,2024-01-06 11:00:00 UTC,Send,BTC,-0.005,USD,$46000,$230,$230,$0.00,Sent to wallet
cb-3,2024-01-07 12:00:00 UTC,Staking Income,ETH,0.001,USD,$2300,$2.30,$2.30,$0,
cb-4,not a date,Buy,ETH,1,USD,$2300,$2300,$2300,$0,
"""

COINBASE_OLD = """Timestamp,Transaction Type,Asset,Quantity Transacted,Spot Price Currency,Spot Price at Transaction,Subtotal,Total (inclusive of fees),Fees,Notes
2023-05-01T08:00:00Z,Buy,ETH,0.5,USD,1800,900,905,5,Bought
2023-05-01T08:00:00Z,Buy,ETH,0.5,USD,1800,900,905,5,Bought
"""

BINANCE_STATEMENT = """User_ID,UTC_Time,Account,Operation,Coin,Change,Remark
1,2024-02-01 09:00:00,Spot,Buy,BTC,0.002,
1,2024-02-01 09:00:00,Spot,Buy,USDT,-90,
1,2024-02-01 09:00:00,Spot,Fee,BNB,-0.0001,
1,2024-02-02 10:00:00,Spot,Deposit,USDT,500,
"""

BINANCE_TRADES = """Date(UTC),Pair,Side,Price,Executed,Amount,Fee
2024-03-01 08:00:00,BTCUSDT,BUY,45000,0.00200000BTC,90.00000000USDT,0.00000200BTC
"""

BINANCE_TRADES_OLD = """Date(UTC),Market,Type,Price,Amount,Total,Fee,Fee Coin
2022-06-01 12:00:00,ETHBTC,SELL,0.05,2,0.1,0.0001,BTC
"""

KRAKEN = '''"txid","refid","time","type","subtype","aclass","asset","wallet","amount","fee","balance"
"L1","T1","2024-04-01 10:00:00.1234","trade","","currency","ZUSD","spot / main","-100.0000","0.2600","899.74"
"L2","T1","2024-04-01 10:00:00.1234","trade","","currency","XXBT","spot / main","0.0025000000","0.0000000000","0.0025"
"L3","S1","2024-04-02 00:00:00","staking","","currency","DOT.S","spot / main","0.5","0","0.5"
'''

GENERIC = """date,asset,type,quantity,price,currency,fee,fee_asset,id
2024-05-01,SOL,buy,10,150,USD,1.5,USD,g-1
2024-05-02,SOL,withdrawal,-4,,,0.01,SOL,g-2
2024-05-03,SOL,buy,1000000000000000,1,USD,,,g-3
"""


def make_account(client, exchange="coinbase", label="Main"):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    response = client.post(f"/organizations/{oid}/exchange-accounts", json={"exchange": exchange, "label": label})
    assert response.status_code == 201, response.text
    return oid, response.json()["id"]


def upload(client, oid, aid, text, name="export.csv", headers=None):
    return client.post(f"/organizations/{oid}/exchange-accounts/{aid}/imports",
                       files={"file": (name, text.encode(), "text/csv")}, headers=headers)


def events(client, oid, aid, **params):
    return client.get(f"/organizations/{oid}/exchange-accounts/{aid}/events",
                      params={"limit": 500, **params}).json()


def test_coinbase_import_maps_rows_and_rejects_bad_ones(client):
    oid, aid = make_account(client)
    run = upload(client, oid, aid, COINBASE)
    assert run.status_code == 201, run.text
    stats = run.json()["stats"]
    assert run.json()["status"] == "succeeded" and run.json()["exchange_account_id"] == aid
    assert stats["format"] == "coinbase" and stats["rows"] == 4
    assert stats["inserted"] == 3 and stats["rejected"] == 1 and stats["raw_new"] == 4
    assert stats["rejected_samples"][0].startswith("line 7:")

    by_id = {e["external_id"]: e for e in events(client, oid, aid)}
    buy = by_id["cb-1"]
    assert buy["event_type"] == "buy" and buy["direction"] == "in" and buy["asset"] == "BTC"
    assert amt(buy["amount"], "0.01") and amt(buy["price"], "45000") and buy["price_currency"] == "USD"
    assert amt(buy["fee_amount"], "5") and buy["fee_asset"] == "USD"
    send = by_id["cb-2"]
    assert send["event_type"] == "withdrawal" and send["direction"] == "out" and amt(send["amount"], "0.005")
    assert send["fee_amount"] is None
    assert by_id["cb-3"]["event_type"] == "reward"
    assert all(e["raw_record_id"] and e["classification"] == "needs_review" for e in by_id.values())


def test_reupload_and_overlapping_exports_are_idempotent(client):
    oid, aid = make_account(client)
    upload(client, oid, aid, COINBASE)
    again = upload(client, oid, aid, COINBASE).json()["stats"]
    assert again["inserted"] == 0 and again["duplicates"] == 3 and again["raw_new"] == 0
    assert len(events(client, oid, aid)) == 3


def test_rows_without_ids_use_content_fingerprints(client):
    oid, aid = make_account(client, "coinbase", "Old export")
    first = upload(client, oid, aid, COINBASE_OLD).json()["stats"]
    assert first["inserted"] == 2  # identical rows are distinct transactions
    second = upload(client, oid, aid, COINBASE_OLD).json()["stats"]
    assert second["inserted"] == 0 and second["duplicates"] == 2


def test_binance_statement_groups_trade_rows_and_resumes_overlap(client):
    oid, aid = make_account(client, "binance")
    first_three = "\n".join(BINANCE_STATEMENT.strip().splitlines()[:4]) + "\n"
    assert upload(client, oid, aid, first_three).json()["stats"]["inserted"] == 3
    stats = upload(client, oid, aid, BINANCE_STATEMENT).json()["stats"]
    assert stats["format"] == "binance_statement" and stats["inserted"] == 1 and stats["duplicates"] == 3
    trade = [e for e in events(client, oid, aid) if e["occurred_at"].startswith("2024-02-01")]
    assert len({e["group_ref"] for e in trade}) == 1
    kinds = {(e["asset"], e["event_type"], e["direction"]) for e in trade}
    assert kinds == {("BTC", "buy", "in"), ("USDT", "buy", "out"), ("BNB", "fee", "out")}


def test_binance_trade_rows_split_into_base_quote_and_fee_legs(client):
    oid, aid = make_account(client, "binance")
    stats = upload(client, oid, aid, BINANCE_TRADES).json()["stats"]
    assert stats["format"] == "binance_trades" and stats["inserted"] == 3
    legs = {e["event_key"].rsplit(":", 1)[1]: e for e in events(client, oid, aid)}
    assert legs["base"]["asset"] == "BTC" and legs["base"]["direction"] == "in"
    assert amt(legs["base"]["amount"], "0.002") and amt(legs["base"]["price"], "45000")
    assert legs["base"]["price_currency"] == "USDT"
    assert legs["quote"]["asset"] == "USDT" and legs["quote"]["direction"] == "out" and amt(legs["quote"]["amount"], "90")
    assert legs["fee"]["asset"] == "BTC" and amt(legs["fee"]["amount"], "0.000002")
    assert len({e["group_ref"] for e in legs.values()}) == 1

    old = upload(client, oid, aid, BINANCE_TRADES_OLD).json()["stats"]
    assert old["inserted"] == 3
    sell = [e for e in events(client, oid, aid) if e["occurred_at"].startswith("2022")]
    assert sorted((e["asset"], e["event_type"], e["direction"]) for e in sell) == [
        ("BTC", "buy", "in"), ("BTC", "fee", "out"), ("ETH", "sell", "out")]


def test_kraken_ledger_normalizes_assets_and_keeps_fiat_legs(client):
    oid, aid = make_account(client, "kraken")
    stats = upload(client, oid, aid, KRAKEN).json()["stats"]
    assert stats["format"] == "kraken_ledger" and stats["inserted"] == 4  # 3 rows + 1 fee leg
    by_key = {e["event_key"]: e for e in events(client, oid, aid)}
    usd = by_key["kraken_ledger:id:L1:main"]
    assert usd["asset"] == "USD" and usd["source_asset"] == "ZUSD" and usd["direction"] == "out"
    assert usd["group_ref"] == "T1" and by_key["kraken_ledger:id:L2:main"]["group_ref"] == "T1"
    assert amt(by_key["kraken_ledger:id:L1:fee"]["amount"], "0.26")
    assert by_key["kraken_ledger:id:L2:main"]["asset"] == "BTC"
    dot = by_key["kraken_ledger:id:L3:main"]
    assert dot["asset"] == "DOT" and dot["source_asset"] == "DOT.S" and dot["event_type"] == "reward"
    assert events(client, oid, aid, group_ref="T1").__len__() == 3


def test_generic_csv_and_out_of_range_rows(client):
    oid, aid = make_account(client, "other", "Ledger export")
    stats = upload(client, oid, aid, GENERIC).json()["stats"]
    assert stats["format"] == "generic" and stats["inserted"] == 2 and stats["rejected"] == 1
    out = next(e for e in events(client, oid, aid) if e["external_id"] == "g-2")
    assert out["direction"] == "out" and amt(out["fee_amount"], "0.01") and out["fee_asset"] == "SOL"


def test_wrong_or_empty_file_is_rejected_without_side_effects(client):
    oid, aid = make_account(client, "coinbase")
    wrong = upload(client, oid, aid, KRAKEN)
    assert wrong.status_code == 422 and "coinbase" in wrong.json()["detail"]
    assert upload(client, oid, aid, "").status_code == 422
    assert client.get(f"/organizations/{oid}/exchange-accounts/{aid}/imports").json() == []
    assert events(client, oid, aid) == []


def test_permissions_review_and_audit(client):
    oid, aid = make_account(client)
    upload(client, oid, aid, COINBASE)
    auth_headers(client, "v@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "v@example.com", "role": "viewer"})
    viewer = auth_headers(client, "v@example.com")
    assert upload(client, oid, aid, COINBASE, headers=viewer).status_code == 403
    assert client.get(f"/organizations/{oid}/exchange-accounts/{aid}/events", headers=viewer).status_code == 200
    outsider = auth_headers(client, "o@example.com")
    assert client.get(f"/organizations/{oid}/exchange-accounts/{aid}/events", headers=outsider).status_code == 404
    assert upload(client, oid, aid, COINBASE, headers=outsider).status_code == 404

    event = events(client, oid, aid)[0]
    url = f"/organizations/{oid}/exchange-events/{event['id']}"
    assert client.patch(url, json={"review_status": "reviewed"}).status_code == 422
    done = client.patch(url, json={"classification": "acquisition", "review_status": "reviewed"})
    assert done.status_code == 200 and done.json()["reviewed_by_user_id"]
    assert client.patch(url, headers=viewer, json={"classification": "spam"}).status_code == 403
    assert len(events(client, oid, aid, review_status="unreviewed")) == 2

    actions = [e["action"] for e in client.get(f"/organizations/{oid}/audit-events").json()]
    for expected in ("exchange_account.created", "exchange_account.csv_imported", "exchange_event.reviewed"):
        assert expected in actions

    dup = client.post(f"/organizations/{oid}/exchange-accounts", json={"exchange": "coinbase", "label": "Main"})
    assert dup.status_code == 409
