from collections import Counter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import httpx
import pytest

from app.main import app
from app.pricing.binance import BinanceClient, BinanceSettings
from app.pricing.deps import get_binance_client_factory
from app.pricing import service as pricing_service
from tests.conftest import auth_headers, engine

EXACT = engine.dialect.name != "sqlite"  # SQLite stores Numeric as a float
WALLET = "0x" + "ab" * 20
OTHER = "0x" + "cd" * 20
USDC_CONTRACT = "0x" + "a0" * 20


def amt(value, expected) -> bool:
    if value is None:
        return False
    a, e = Decimal(str(value)), Decimal(str(expected))
    return a == e if EXACT else abs(a - e) <= Decimal("1e-12") * max(Decimal(1), abs(e))


def ms(day: date) -> int:
    return int(datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000)


class FakeBinance:
    """Daily closes and tickers per symbol; unknown symbols fail like Binance (-1121)."""

    def __init__(self):
        self.daily: dict[str, dict[date, str]] = {}
        self.ticker: dict[str, str] = {}
        self.calls: Counter = Counter()
        self.fail_next: list[int] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.rsplit("/", 1)[-1]
        symbol = request.url.params.get("symbol")
        self.calls[(path, symbol)] += 1
        if self.fail_next:
            return httpx.Response(self.fail_next.pop(0), json={"code": -1003, "msg": "Too many requests"})
        if path == "klines":
            if symbol not in self.daily:
                return httpx.Response(400, json={"code": -1121, "msg": "Invalid symbol."})
            start, end = int(request.url.params["startTime"]), int(request.url.params["endTime"])
            rows = [[ms(d), "0", "0", "0", close, "0", ms(d) + 86_399_999]
                    for d, close in sorted(self.daily[symbol].items()) if start <= ms(d) <= end]
            return httpx.Response(200, json=rows)
        if path == "price":
            if symbol not in self.ticker:
                return httpx.Response(400, json={"code": -1121, "msg": "Invalid symbol."})
            return httpx.Response(200, json={"symbol": symbol, "price": self.ticker[symbol]})
        return httpx.Response(404, json={"msg": "unknown"})

    def klines_calls(self) -> int:
        return sum(n for (path, _), n in self.calls.items() if path == "klines")


@pytest.fixture()
def binance():
    fake = FakeBinance()
    settings = BinanceSettings(base_url="https://binance.test", min_interval=0)
    app.dependency_overrides[get_binance_client_factory] = lambda: (
        lambda: BinanceClient(settings, http=httpx.Client(transport=httpx.MockTransport(fake)), sleep=lambda _: None)
    )
    pricing_service._live_cache.clear()
    yield fake
    app.dependency_overrides.pop(get_binance_client_factory, None)


D1, D2, D3 = date(2024, 2, 10), date(2024, 2, 11), date(2024, 3, 1)


def org(client, currency="USD", name="Books"):
    return client.post("/organizations", json={"name": name, "functional_currency": currency}).json()["id"]


def exchange_events(client, oid, csv: str, label="Main"):
    account = client.post(f"/organizations/{oid}/exchange-accounts", json={"exchange": "other", "label": label}).json()
    response = client.post(f"/organizations/{oid}/exchange-accounts/{account['id']}/imports",
                           files={"file": ("x.csv", csv.encode(), "text/csv")})
    assert response.status_code == 201, response.text
    return account["id"]


def listed(client, oid, account_id):
    response = client.get(f"/organizations/{oid}/exchange-accounts/{account_id}/events", params={"limit": 500})
    assert response.status_code == 200, response.text
    return response.json()


def fetch(client, oid, **params):
    response = client.post(f"/organizations/{oid}/pricing/fetch-missing", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def wallet_events(client, oid, events):
    wallet = client.post(f"/organizations/{oid}/blockchain/wallets", json={"chain_id": 1, "address": WALLET}).json()
    response = client.post(f"/organizations/{oid}/blockchain/wallets/{wallet['id']}/events",
                           json={"source": "etherscan_api", "events": events})
    assert response.status_code in (200, 201), response.text
    return wallet["id"]


def chain_event(n, day, **kw):
    return {"tx_hash": "0x" + f"{n:064x}", "tx_type": "normal", "block_number": 19_000_000 + n,
            "block_timestamp": f"{day.isoformat()}T12:00:00Z", "from_address": OTHER, "to_address": WALLET,
            "asset_symbol": "ETH", "amount": "1", **kw}


GENERIC = """date,asset,type,quantity,price,currency,id
2024-02-10,BTC,buy,0.5,,,g1
2024-02-11,BTC,buy,0.25,,,g2
2024-02-10,ETH,buy,2,2500,USDT,g3
2024-02-10,SOL,buy,10,100,USD,g4
2024-03-01,USDT,deposit,100,,,g5
"""


def test_fetch_missing_values_events_from_daily_closes(client, binance):
    binance.daily = {"BTCUSDT": {D1: "47000.12", D2: "48000.5"}, "ETHUSDT": {D1: "2480.01"}}
    oid = org(client)
    account = exchange_events(client, oid, GENERIC)
    status = client.get(f"/organizations/{oid}/pricing/status").json()
    assert status["unpriced_events"] == 4 and status["supported"] is True

    result = fetch(client, oid)
    assert result["priced"] == 4 and result["failed"] == 0 and result["assets_remaining"] == 0

    rows = {e["external_id"]: e for e in listed(client, oid, account)}
    btc = rows["g1"]["valuation"]
    assert btc["method"] == "market" and btc["currency"] == "USD" and btc["price_date"] == "2024-02-10"
    assert amt(btc["unit_price"], "47000.12") and amt(btc["value"], "23500.06")
    assert "BTCUSDT" in btc["source"] and "2024-02-10" in btc["source"]
    assert amt(rows["g2"]["valuation"]["unit_price"], "48000.5")
    # priced in USDT by the import, which is not the organization's currency: fetched
    assert rows["g3"]["valuation"]["method"] == "market" and amt(rows["g3"]["valuation"]["unit_price"], "2480.01")
    # priced in USD by the import: kept as is, never fetched
    assert rows["g4"]["valuation"]["method"] == "import" and amt(rows["g4"]["valuation"]["value"], "1000")
    # USDT is 1 USD without asking Binance (Apna's USD peg)
    assert amt(rows["g5"]["valuation"]["unit_price"], "1") and "USD peg" in rows["g5"]["valuation"]["source"]
    assert ("klines", "USDTUSDT") not in binance.calls

    assert fetch(client, oid)["candidates"] == 0  # nothing left
    actions = [a["action"] for a in client.get(f"/organizations/{oid}/audit-events").json()]
    assert "pricing.fetched" in actions


def test_pair_fallback_and_shared_cache(client, binance):
    binance.daily = {"NEWUSDC": {D1: "3.5"}, "BTCUSDT": {D1: "47000"}}
    oid = org(client)
    account = exchange_events(client, oid, "date,asset,quantity,id\n2024-02-10,NEW,4,n1\n2024-02-10,BTC,1,b1\n")
    fetch(client, oid)
    new = {e["external_id"]: e for e in listed(client, oid, account)}["n1"]["valuation"]
    assert "NEWUSDC" in new["source"] and amt(new["value"], "14")
    assert binance.calls[("klines", "NEWUSDT")] == 1  # tried first, invalid

    # a second organization prices the same day from the cache, without calling Binance
    before = binance.klines_calls()
    other = org(client, name="Other")
    exchange_events(client, other, "date,asset,quantity,id\n2024-02-10,BTC,2,b2\n")
    assert fetch(client, other)["priced"] == 1
    assert binance.klines_calls() == before


def test_cross_rates_for_other_currencies(client, binance):
    binance.daily = {
        "BTCEUR": {D1: "43000"},                       # direct pair
        "ETHUSDT": {D1: "2200"}, "EURUSDT": {D1: "1.1"},  # ETH in EUR through USDT
        "BTCUSDT": {D1: "47000"}, "USDTPKR": {D1: "280"},  # PKR only as USDT/PKR: multiply
    }
    eur = org(client, currency="EUR", name="Euro")
    account = exchange_events(client, eur, "date,asset,quantity,id\n2024-02-10,BTC,1,b\n2024-02-10,ETH,1,e\n")
    fetch(client, eur)
    rows = {e["external_id"]: e["valuation"] for e in listed(client, eur, account)}
    assert "BTCEUR" in rows["b"]["source"] and amt(rows["b"]["unit_price"], "43000")
    assert rows["e"]["source"].startswith("Binance daily close ETHUSDT / EURUSDT")
    assert amt(rows["e"]["unit_price"], "2000")

    pkr = org(client, currency="PKR", name="Rupee")
    account = exchange_events(client, pkr, "date,asset,quantity,id\n2024-02-10,BTC,1,b\n")
    fetch(client, pkr)
    row = listed(client, pkr, account)[0]["valuation"]
    assert "BTCUSDT / USDTPKR" in row["source"] and amt(row["unit_price"], "13160000")


def test_today_missing_days_and_unknown_assets_are_reported(client, binance):
    today = datetime.now(timezone.utc).date()
    binance.daily = {"BTCUSDT": {D1: "47000", today: "50000"}}
    oid = org(client)
    exchange_events(client, oid, f"date,asset,quantity,id\n{today.isoformat()},BTC,1,t\n2024-02-10,BTC,1,a\n"
                                 "2020-01-01,BTC,1,old\n2024-02-10,NOPE,5,x\n")
    result = fetch(client, oid)
    assert result["priced"] == 1 and result["failed"] == 3
    messages = {f["message"]: f for f in result["failures"]}
    assert any("has not finished" in m for m in messages)
    assert any("No Binance daily candle" in m for m in messages)
    nope = next(f for f in result["failures"] if f["asset"] == "NOPE")
    assert "No Binance spot pair found (NOPEUSDT, NOPEUSDC, NOPEFDUSD)" in nope["message"]
    # today's open candle is never cached
    from sqlalchemy import select
    from app.models import MarketPrice
    from tests.conftest import TestingSession
    with TestingSession() as db:
        assert set(db.scalars(select(MarketPrice.price_date))) == {D1}


def test_lookalike_tickers_need_an_explicit_mapping(client, binance):
    binance.daily = {"ETHUSDT": {D1: "2500"}}
    oid = org(client)
    # CSV imports refuse such tickers; on-chain and Apna data can still carry them
    wallet = wallet_events(client, oid, [chain_event(1, D1, asset_symbol="\u0415TH")])  # Cyrillic E
    failure = fetch(client, oid)["failures"][0]
    assert "non-ASCII/lookalike" in failure["message"] and "U+0415" in failure["message"]
    assert client.post(f"/organizations/{oid}/pricing/mappings",
                       json={"asset": "ЕTH", "market_symbol": "eth"}).status_code == 201
    assert fetch(client, oid)["priced"] == 1
    events = client.get(f"/organizations/{oid}/blockchain/wallets/{wallet}/events").json()
    assert amt(events[0]["valuation"]["unit_price"], "2500")


def test_onchain_tokens_are_priced_only_through_a_contract_mapping(client, binance):
    binance.daily = {"ETHUSDT": {D1: "2500"}, "USDCUSDT": {D1: "0.9998"}}
    oid = org(client)
    wallet_events(client, oid, [
        chain_event(1, D1),
        chain_event(2, D1, tx_type="erc20", log_index=3, asset_symbol="USDC", asset_contract=USDC_CONTRACT,
                    amount="250"),
        chain_event(3, D1, tx_type="erc20", log_index=4, asset_symbol="SCAM", asset_contract="0x" + "99" * 20,
                    amount="1000000"),
    ])
    result = fetch(client, oid)
    assert result["priced"] == 1
    token = next(f for f in result["failures"] if f["asset"] == "USDC")
    assert "is not verified" in token["message"] and token["asset_key"] == f"token:1:{USDC_CONTRACT}"

    mapping = client.post(f"/organizations/{oid}/pricing/mappings",
                          json={"asset": token["asset_key"], "market_symbol": "USDC"})
    assert mapping.status_code == 201, mapping.text
    assert fetch(client, oid)["priced"] == 1
    wallet = client.get(f"/organizations/{oid}/blockchain/wallets").json()[0]
    events = client.get(f"/organizations/{oid}/blockchain/wallets/{wallet['id']}/events").json()
    by_symbol = {e["asset_symbol"]: e for e in events}
    assert amt(by_symbol["ETH"]["valuation"]["value"], "2500")
    assert amt(by_symbol["USDC"]["valuation"]["value"], "249.95")
    assert by_symbol["SCAM"]["valuation"] is None


def test_spam_and_ignored_events_are_not_priced(client, binance):
    binance.daily = {"BTCUSDT": {D1: "47000"}}
    oid = org(client)
    account = exchange_events(client, oid, "date,asset,quantity,id\n2024-02-10,BTC,1,a\n2024-02-10,BTC,2,b\n")
    spam = next(e for e in listed(client, oid, account) if e["external_id"] == "b")
    client.patch(f"/organizations/{oid}/exchange-events/{spam['id']}", json={"classification": "spam"})
    assert fetch(client, oid)["candidates"] == 1


def test_batches_of_assets(client, binance):
    binance.daily = {f"A{i}USDT": {D1: "1"} for i in range(5)}
    oid = org(client)
    exchange_events(client, oid, "date,asset,quantity,id\n" + "".join(f"2024-02-10,A{i},1,x{i}\n" for i in range(5)))
    first = fetch(client, oid, max_assets=2)
    assert first["assets_processed"] == 2 and first["assets_remaining"] == 3 and first["events_remaining"] == 3
    fetch(client, oid, max_assets=2)
    last = fetch(client, oid, max_assets=2)
    assert last["assets_remaining"] == 0 and last["priced"] == 1


def test_manual_valuation_and_clearing(client, binance):
    binance.daily = {"BTCUSDT": {D1: "47000"}}
    oid = org(client)
    account = exchange_events(client, oid, "date,asset,quantity,id\n2024-02-10,BTC,0.5,a\n")
    event = listed(client, oid, account)[0]
    response = client.put(f"/organizations/{oid}/valuations/exchange/{event['id']}",
                          json={"unit_price": "46000.25", "note": "OTC desk confirmation"})
    assert response.status_code == 200, response.text
    assert response.json()["method"] == "manual" and amt(response.json()["value"], "23000.125")
    assert fetch(client, oid)["candidates"] == 0  # a manual price is not overwritten

    viewer = auth_headers(client, "viewer@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "viewer@example.com", "role": "viewer"})
    assert client.put(f"/organizations/{oid}/valuations/exchange/{event['id']}", headers=viewer,
                      json={"unit_price": "1"}).status_code == 403
    assert client.get(f"/organizations/{oid}/pricing/status", headers=viewer).status_code == 200

    assert client.delete(f"/organizations/{oid}/valuations/exchange/{event['id']}").status_code == 204
    assert listed(client, oid, account)[0]["valuation"] is None
    assert fetch(client, oid)["priced"] == 1
    actions = [a["action"] for a in client.get(f"/organizations/{oid}/audit-events").json()]
    assert "exchange_event.valued" in actions and "exchange_event.valuation_cleared" in actions

    stranger = auth_headers(client, "stranger@example.com")
    assert client.put(f"/organizations/{oid}/valuations/exchange/{event['id']}", headers=stranger,
                      json={"unit_price": "1"}).status_code == 404
    other = org(client, name="Other")
    assert client.put(f"/organizations/{other}/valuations/exchange/{event['id']}",
                      json={"unit_price": "1"}).status_code == 404


def test_mapping_rules(client, binance):
    oid = org(client)
    url = f"/organizations/{oid}/pricing/mappings"
    assert client.post(url, json={"asset": "weth", "market_symbol": "ETH"}).json()["asset"] == "WETH"
    assert client.post(url, json={"asset": "WETH", "market_symbol": "ETH"}).status_code == 409
    assert client.post(url, json={"asset": "X", "market_symbol": "E-TH"}).status_code == 422
    assert client.post(url, json={"asset": "token:1:0x123", "market_symbol": "ETH"}).status_code == 422
    created = client.post(url, json={"asset": f"TOKEN:1:{USDC_CONTRACT.upper().replace('0X', '0x')}",
                                     "market_symbol": "USDC"}).json()
    assert created["asset"] == f"token:1:{USDC_CONTRACT}"
    assert client.delete(f"{url}/{created['id']}").status_code == 204
    assert [m["asset"] for m in client.get(url).json()] == ["WETH"]


def test_mappings_from_an_imported_apna_backup(client, binance):
    import json
    oid = org(client)
    backup = {"transactions": [], "accounts": [], "settings": {"currency": "USD", "org": "Books",
                                                               "binanceSymbols": {"WBTC": "BTC", "BAD": "no!"}}}
    stats = client.post(f"/organizations/{oid}/apna-backup",
                        files={"file": ("b.json", json.dumps(backup).encode(), "application/json")}).json()["import_run"]["stats"]
    assert stats["price_mappings_created"] == 1
    assert any("BAD=no!" in w for w in stats["warnings"])
    client.delete(f"/organizations/{oid}/pricing/mappings/{client.get(f'/organizations/{oid}/pricing/mappings').json()[0]['id']}")
    again = client.post(f"/organizations/{oid}/pricing/mappings/from-apna").json()
    assert again["found"] == 2 and [m["asset"] for m in again["created"]] == ["WBTC"] and len(again["problems"]) == 1


def test_live_prices(client, binance):
    binance.ticker = {"BTCUSDT": "65000.5", "ETHUSDT": "3100"}
    oid = org(client)
    exchange_events(client, oid, "date,asset,quantity,id\n2024-02-10,BTC,1,a\n2024-02-10,ETH,1,b\n2024-02-10,ZZZ,1,c\n")
    result = client.get(f"/organizations/{oid}/pricing/live").json()
    prices = {p["asset"]: p for p in result["prices"]}
    assert amt(prices["BTC"]["price"], "65000.5") and prices["BTC"]["symbol"] == "BTCUSDT"
    assert result["failures"][0]["asset"] == "ZZZ"
    calls = binance.calls[("price", "BTCUSDT")]
    client.get(f"/organizations/{oid}/pricing/live", params={"assets": "BTC"})
    assert binance.calls[("price", "BTCUSDT")] == calls  # cached for a minute


def test_unsupported_currency(client, binance):
    oid = org(client, currency="JPY")
    assert client.get(f"/organizations/{oid}/pricing/status").json()["supported"] is False
    response = client.post(f"/organizations/{oid}/pricing/fetch-missing")
    assert response.status_code == 422 and "does not support JPY" in response.json()["detail"]


def test_rate_limits_are_retried_and_errors_reported(client, binance):
    binance.daily = {"BTCUSDT": {D1: "47000"}}
    binance.fail_next = [429, 503]
    oid = org(client)
    exchange_events(client, oid, "date,asset,quantity,id\n2024-02-10,BTC,1,a\n")
    assert fetch(client, oid)["priced"] == 1

    binance.fail_next = [429] * 10
    exchange_events(client, oid, "date,asset,quantity,id\n2024-02-11,ETH,1,b\n", label="Second")
    result = fetch(client, oid)
    assert result["priced"] == 0 and "after retries" in result["failures"][0]["message"]


def test_daily_closes_are_requested_in_chunks_of_1000_days():
    fake = FakeBinance()
    start = date(2019, 1, 1)
    fake.daily = {"BTCUSDT": {start + timedelta(days=i): "1" for i in range(1500)}}
    client = BinanceClient(BinanceSettings(base_url="https://binance.test", min_interval=0),
                           http=httpx.Client(transport=httpx.MockTransport(fake)), sleep=lambda _: None)
    prices = client.daily_closes("BTCUSDT", start, start + timedelta(days=1499))
    assert len(prices) == 1500 and fake.calls[("klines", "BTCUSDT")] == 2
