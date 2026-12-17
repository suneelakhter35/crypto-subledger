import copy
import json
from decimal import Decimal

from tests.conftest import auth_headers, engine

EXACT = engine.dialect.name != "sqlite"  # SQLite stores Numeric as a float

ETH_WALLET = "0x" + "ab" * 20
OTHER = "0x" + "cd" * 20


def amt(value, expected: str) -> bool:
    if value is None:
        return False
    a, e = Decimal(str(value)), Decimal(expected)
    # SQLite keeps ~15 significant digits; PostgreSQL must match exactly.
    return a == e if EXACT else abs(a - e) <= Decimal("1e-12") * max(Decimal(1), abs(e))


def backup() -> dict:
    """Shaped like apna-subledger-backup.json as the browser app writes it (see assets/app.js)."""
    return {
        "settings": {"org": "My Crypto Business", "currency": "USD", "method": "FIFO", "country": "US",
                     "taxYear": "2024", "binanceSymbols": {"WETH": "ETH"}},
        "accounts": [
            ["1000", "Cash and fiat", "Asset"], ["1100", "Crypto assets", "Asset"],
            ["1200", "Exchange receivable", "Asset"], ["2000", "Exchange payable", "Liability"],
            ["3000", "Owner equity", "Equity"], ["4000", "Realized gains", "Income"],
            ["5000", "Trading fees", "Expense"], ["4100", "Crypto rewards income", "Income"],
            ["5100", "Realized losses", "Expense"],
        ],
        "wallets": [
            {"id": 1, "name": "Hot wallet", "token": "ETH", "network": "ethereum", "address": ETH_WALLET.upper().replace("0X", "0x"),
             "tokenAddress": "", "decimals": 18, "apiBalance": 1.25, "apiBalanceCheckedAt": "2024-06-01T10:00:00.000Z"},
            {"id": 2, "name": "Cold BTC", "token": "BTC", "network": "bitcoin", "address": "bc1qexampleaddress0000000000000000000000"},
            {"id": 3, "name": "Phantom", "token": "SOL", "network": "solana", "address": "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"},
        ],
        "transactions": [
            # Manual entry (add()): no source, no sourceKey; reviewed and posted.
            {"id": 1704067200000, "date": "2024-01-01", "asset": "BTC", "type": "Buy", "category": "Trading",
             "qty": 0.1, "price": 42000.12, "priceCurrency": "USD", "fee": 5, "feeCurrency": "USD",
             "from": "", "to": "", "wallet": "Coinbase", "status": "Reviewed", "reconciled": True,
             "accountingStatus": "Posted · J-1", "journalEntryId": "J-1"},
            # Coinbase CSV row (mapExchangeCSVRow).
            {"id": 1704153600001, "date": "2024-01-02", "asset": "ETH", "type": "Buy", "qty": 0.75, "price": 2250,
             "priceCurrency": "USD", "fee": 12.5, "feeCurrency": "USD", "priceSource": "Coinbase CSV",
             "notes": "Coinbase Buy; Bought ETH", "txHash": "cbdemo-1", "source": "exchange-coinbase",
             "wallet": "Coinbase", "accountId": "exchange:coinbase", "category": "Trading", "reconciled": False,
             "sourceKey": "exchange-coinbase:cbdemo-1", "status": "Needs review"},
            # Etherscan ERC-20 transfer in (sync); price not fetched yet.
            {"id": 1704240000002, "date": "2024-01-03", "asset": "USDC", "type": "Deposit", "qty": 250, "price": 0,
             "priceCurrency": "USD", "fee": 0, "txHash": "0x" + "11" * 32, "logIndex": 7, "chainId": 1,
             "tokenContract": "0x" + "ef" * 20, "from": OTHER, "to": ETH_WALLET, "wallet": ETH_WALLET,
             "accountId": f"ethereum:{ETH_WALLET}", "network": "Ethereum mainnet", "source": "etherscan-1",
             "sourceKey": f"etherscan:1:{'0x' + '11' * 32}:7:USDC", "category": "Wallet movement",
             "status": "Needs review", "reconciled": False},
            # Bitcoin sync row with a crypto fee (syncBitcoinAddress).
            {"id": 1704326400003, "date": "2024-01-04", "asset": "BTC", "type": "Withdrawal", "qty": 0.02,
             "price": 0, "priceCurrency": "USD", "fee": 0.00001234, "feeAsset": "BTC",
             "priceSource": "mempool.space public address history",
             "notes": "Bitcoin address net movement; confirmed; network fee requires review",
             "txHash": "f" * 64, "source": "mempool-bitcoin", "sourceKey": f"mempool-bitcoin:bc1qx:{'f' * 64}",
             "wallet": "bc1qx", "accountId": "bitcoin:bc1qx", "network": "Bitcoin", "status": "Needs review"},
            # Transfer into the saved wallet -> direction "in".
            {"id": 1704412800004, "date": "2024-01-05", "asset": "ETH", "type": "Transfer", "qty": 0.5, "price": 2300,
             "priceCurrency": "USD", "fee": 0, "from": OTHER, "to": ETH_WALLET, "wallet": ETH_WALLET,
             "accountId": f"ethereum:{ETH_WALLET}", "status": "Reviewed", "sourceKey": "manual-transfer-1"},
            # Reward with a legacy row that has no currency metadata (treated as USD).
            {"id": 1704499200005, "date": "2024-01-06", "asset": "ETH", "type": "Reward", "qty": "0.0012",
             "price": 2300, "fee": 0, "status": "Reviewed"},
            # Duplicate sourceKey (Apna's integrity check warns about these): both rows kept.
            {"id": 1704585600006, "date": "2024-01-07", "asset": "SOL", "type": "Sell", "qty": 2, "price": 100,
             "priceCurrency": "USD", "fee": 0, "sourceKey": "dup-key", "status": "Needs review"},
            {"id": 1704672000007, "date": "2024-01-08", "asset": "SOL", "type": "Sell", "qty": 1, "price": 110,
             "priceCurrency": "USD", "fee": 0, "sourceKey": "dup-key", "status": "Needs review"},
            # Unusable row.
            {"id": 1704758400008, "date": "not a date", "asset": "BTC", "type": "Buy", "qty": 1, "price": 1},
        ],
        "journalEntries": [
            {"id": "J-1", "transactionId": 1704067200000, "date": "2024-01-01", "currency": "USD",
             "memo": "Buy · BTC", "status": "Reversed", "createdAt": "2024-01-01T09:00:00.000Z",
             "reversedAt": "2024-01-02T09:00:00.000Z", "reversalReason": "Transaction details edited",
             "isReversal": False, "reverses": "",
             "lines": [{"accountCode": "1100", "accountName": "Crypto assets", "debit": 4206.01, "credit": 0,
                        "asset": "BTC", "quantity": 0.1},
                       {"accountCode": "1000", "accountName": "Cash and fiat", "debit": 0, "credit": 4206.01}]},
            {"id": "J-2", "transactionId": 1704067200000, "date": "2024-01-01", "currency": "USD",
             "memo": "Reversal: Transaction details edited", "status": "Posted", "isReversal": True,
             "reverses": "J-1",
             "lines": [{"accountCode": "1100", "debit": 0, "credit": 4206.01},
                       {"accountCode": "1000", "debit": 4206.01, "credit": 0}]},
            {"id": "J-3", "transactionId": 1704067200000, "date": "2024-01-01", "currency": "USD",
             "memo": "Buy · BTC", "status": "Posted", "isReversal": False, "reverses": "",
             "lines": [{"accountCode": "1100", "debit": 4206.01, "credit": 0},
                       {"accountCode": "1000", "debit": 0, "credit": 4206.01}]},
            {"id": "J-5", "transactionId": 1704499200005, "date": "2024-01-06", "currency": "USD",
             "memo": "Draft", "status": "Draft",
             "lines": [{"accountCode": "1100", "debit": 1, "credit": 0}, {"accountCode": "4100", "debit": 0, "credit": 1}]},
            {"id": "J-4", "transactionId": 1704499200005, "date": "2024-01-06", "currency": "USD",
             "memo": "Reward · ETH", "status": "Posted",
             "lines": [{"accountCode": "1100", "debit": 2.76, "credit": 0},
                       {"accountCode": "4100", "debit": 0, "credit": 2.75}]},
        ],
    }


def upload(client, oid, data, name="apna-subledger-backup.json", headers=None):
    content = data if isinstance(data, bytes) else json.dumps(data).encode()
    return client.post(f"/organizations/{oid}/apna-backup", headers=headers,
                       files={"file": (name, content, "application/json")})


def new_org(client, currency="USD"):
    return client.post("/organizations", json={"name": "Books", "functional_currency": currency}).json()["id"]


def events(client, oid, account_id, **params):
    response = client.get(f"/organizations/{oid}/exchange-accounts/{account_id}/events",
                          params={"limit": 500, **params})
    assert response.status_code == 200, response.text
    return response.json()


def test_full_backup_imports_into_events_accounts_journals_and_wallets(client):
    oid = new_org(client)
    response = upload(client, oid, backup())
    assert response.status_code == 201, response.text
    body = response.json()
    account, stats = body["exchange_account"], body["import_run"]["stats"]
    assert account["exchange"] == "apna" and account["label"] == "My Crypto Business"
    assert body["import_run"]["status"] == "succeeded"
    assert stats["rows"] == 9 and stats["inserted"] == 8 and stats["rejected"] == 1
    assert "invalid date" in stats["rejected_samples"][0]
    assert stats["reviewed_carried_over"] == 3
    assert stats["accounts_created"] == 9
    assert stats["journal_entries_imported"] == 3 and stats["journal_entries_skipped"] == 2
    assert any("J-5" in w and "'Draft'" in w for w in stats["warnings"])
    assert stats["wallets_created"] == 1 and stats["wallets_not_supported"] == 2
    assert stats["kept_for_later"] == {"method": "FIFO", "country": "US", "taxYear": "2024"}
    assert stats["price_mappings_created"] == 1
    mappings = client.get(f"/organizations/{oid}/pricing/mappings").json()
    assert [(m["asset"], m["market_symbol"]) for m in mappings] == [("WETH", "ETH")]
    assert any("J-4" in w and "does not balance" in w for w in stats["warnings"])
    # transactions + settings + accounts + wallets + journal entries, each kept as a raw record
    assert stats["raw_new"] == 9 + 1 + 9 + 3 + 5

    rows = {e["external_id"] or e["description"]: e for e in events(client, oid, account["id"])}
    assert len(events(client, oid, account["id"])) == 8

    manual = next(e for e in events(client, oid, account["id"]) if e["event_type"] == "buy" and e["asset"] == "BTC")
    assert manual["direction"] == "in" and manual["classification"] == "acquisition"
    assert manual["review_status"] == "reviewed" and manual["review_note"] == "Reviewed in Apna SubLedger"
    assert amt(manual["amount"], "0.1") and amt(manual["price"], "42000.12") and manual["price_currency"] == "USD"
    assert amt(manual["fee_amount"], "5") and manual["fee_asset"] == "USD"
    assert manual["source_type"] == "manual" and manual["occurred_at"].startswith("2024-01-01")

    coinbase = rows["cbdemo-1"]
    assert coinbase["source_type"] == "exchange-coinbase" and coinbase["review_status"] == "unreviewed"
    assert coinbase["description"] == "Coinbase · Coinbase Buy; Bought ETH"

    usdc = rows["0x" + "11" * 32]
    assert usdc["classification"] == "transfer_in" and usdc["price"] is None and usdc["fee_amount"] is None

    btc_out = rows["f" * 64]
    assert btc_out["direction"] == "out" and btc_out["classification"] == "transfer_out"
    assert amt(btc_out["fee_amount"], "0.00001234") and btc_out["fee_asset"] == "BTC"

    by_type = {}
    for e in events(client, oid, account["id"]):
        by_type.setdefault(e["event_type"], []).append(e)
    assert by_type["transfer"][0]["direction"] == "in" and by_type["transfer"][0]["classification"] == "self_transfer"
    reward = by_type["reward"][0]
    assert reward["classification"] == "income" and reward["price_currency"] == "USD" and amt(reward["amount"], "0.0012")
    assert len(by_type["sell"]) == 2  # duplicate sourceKey rows both kept

    # Chart of accounts and journal entries: J-1, its reversal J-2, and J-3; trial balance nets to J-3.
    codes = {a["code"]: a for a in client.get(f"/organizations/{oid}/accounts").json()}
    assert codes["2000"]["account_type"] == "liability" and codes["4100"]["name"] == "Crypto rewards income"
    tb = client.get(f"/organizations/{oid}/trial-balance").json()
    assert amt(tb["total_debits"]["USD"], "12618.03") and amt(tb["total_credits"]["USD"], "12618.03")
    balances = {line["account_code"]: line for line in tb["lines"]}
    assert amt(balances["1100"]["net_debit"], "4206.01") and amt(balances["1000"]["net_debit"], "-4206.01")

    wallets = client.get(f"/organizations/{oid}/blockchain/wallets").json()
    assert [(w["chain_id"], w["address"], w["label"]) for w in wallets] == [(1, ETH_WALLET, "Hot wallet")]

    actions = [a["action"] for a in client.get(f"/organizations/{oid}/audit-events", params={"limit": 100}).json()]
    assert actions.count("journal_entry.imported") == 3
    assert "organization.apna_backup_imported" in actions


def test_reversal_link_and_posted_dates(client):
    from sqlalchemy import select
    from app.models import JournalEntry
    from tests.conftest import TestingSession

    oid = new_org(client)
    assert upload(client, oid, backup()).status_code == 201
    with TestingSession() as db:
        entries = {e.entry_number: e for e in db.scalars(select(JournalEntry).where(JournalEntry.organization_id == oid))}
    assert set(entries) == {"APNA-J-1", "APNA-J-2", "APNA-J-3"}
    assert entries["APNA-J-2"].reversal_of_id == entries["APNA-J-1"].id
    assert all(e.status == "posted" for e in entries.values())
    assert entries["APNA-J-1"].posted_at.year == 2024
    assert entries["APNA-J-1"].source_ref == "apna:transaction:1704067200000:J-1"


def test_reimport_skips_everything_and_reports_changed_rows(client):
    oid = new_org(client)
    first = upload(client, oid, backup()).json()
    again = upload(client, oid, backup())
    assert again.status_code == 201, again.text
    stats = again.json()["import_run"]["stats"]
    assert again.json()["exchange_account"]["id"] == first["exchange_account"]["id"]
    assert stats["inserted"] == 0 and stats["duplicates"] == 8 and stats["rejected"] == 1
    assert stats["raw_new"] == 0 and stats["changed_since_last_import"] == 0
    assert stats["accounts_existing"] == 9 and stats["accounts_created"] == 0
    assert stats["journal_entries_existing"] == 3 and stats["journal_entries_imported"] == 0
    assert stats["wallets_existing"] == 1

    edited = backup()
    edited["transactions"][1]["price"] = 2260
    later = upload(client, oid, edited).json()["import_run"]["stats"]
    assert later["changed_since_last_import"] == 1 and later["inserted"] == 0 and later["raw_new"] == 1
    coinbase = [e for e in events(client, oid, first["exchange_account"]["id"]) if e["external_id"] == "cbdemo-1"]
    assert len(coinbase) == 1 and amt(coinbase[0]["price"], "2250")  # existing events are not rewritten


def test_existing_account_codes_are_kept(client):
    oid = new_org(client)
    client.post(f"/organizations/{oid}/accounts", json={"code": "1000", "name": "Bank", "account_type": "asset"})
    stats = upload(client, oid, backup()).json()["import_run"]["stats"]
    assert stats["accounts_existing"] == 1 and stats["accounts_created"] == 8
    assert any("Account 1000 already exists as 'Bank'" in w for w in stats["warnings"])


def test_currency_mismatch_is_rejected_and_nothing_is_saved(client):
    oid = new_org(client, currency="PKR")
    response = upload(client, oid, backup())
    assert response.status_code == 422
    assert "uses PKR" in response.json()["detail"]
    assert client.get(f"/organizations/{oid}/exchange-accounts").json() == []
    assert client.get(f"/organizations/{oid}/accounts").json() == []


def test_malformed_files_are_rejected(client):
    oid = new_org(client)
    assert "not a readable JSON" in upload(client, oid, b"{not json").json()["detail"]
    assert upload(client, oid, b"   ").status_code == 422
    for bad in ([], {"transactions": [], "accounts": []},
                {"transactions": [], "accounts": [], "settings": {"currency": "XYZ"}},
                {"transactions": [None], "accounts": [], "settings": {"currency": "USD"}},
                {"transactions": [], "accounts": [["", "x", "Asset"]], "settings": {"currency": "USD"}},
                {"transactions": [], "accounts": [], "settings": {"currency": "USD"}, "journalEntries": {}}):
        response = upload(client, oid, bad)
        assert response.status_code == 422, bad
        assert "Not a valid Apna SubLedger backup" in response.json()["detail"]


def test_legacy_backup_without_wallets_or_journal(client):
    oid = new_org(client)
    legacy = {"transactions": [{"id": 1, "date": "2023-03-01", "asset": "ETH", "type": "Buy", "qty": 1,
                                "price": 1500, "fee": 0}],
              "accounts": [["1000", "Cash", "Asset"]], "settings": {"currency": "USD", "org": "Old"}}
    response = upload(client, oid, legacy)
    assert response.status_code == 201, response.text
    stats = response.json()["import_run"]["stats"]
    assert stats["inserted"] == 1 and stats["journal_entries_imported"] == 0 and stats["wallets_created"] == 0


def test_closed_period_blocks_the_whole_import(client):
    oid = new_org(client)
    period = client.post(f"/organizations/{oid}/periods",
                         json={"name": "2024-01", "start_date": "2024-01-01", "end_date": "2024-01-31"}).json()
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/close").status_code == 200
    response = upload(client, oid, backup())
    assert response.status_code == 422
    assert "closed period" in response.json()["detail"] and "nothing was imported" in response.json()["detail"]
    assert client.get(f"/organizations/{oid}/exchange-accounts").json() == []
    assert client.get(f"/organizations/{oid}/blockchain/wallets").json() == []


def test_only_admins_can_import(client):
    oid = new_org(client)
    accountant = auth_headers(client, "acct@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "acct@example.com", "role": "accountant"})
    assert upload(client, oid, backup(), headers=accountant).status_code == 403
    stranger = auth_headers(client, "stranger@example.com")
    assert upload(client, oid, backup(), headers=stranger).status_code == 404


def test_csv_upload_to_apna_account_is_refused(client):
    oid = new_org(client)
    account_id = upload(client, oid, backup()).json()["exchange_account"]["id"]
    response = client.post(f"/organizations/{oid}/exchange-accounts/{account_id}/imports",
                           files={"file": ("x.csv", b"date,asset,quantity\n2024-01-01,BTC,1\n", "text/csv")})
    assert response.status_code == 422 and "Apna SubLedger backup" in response.json()["detail"]


def test_imported_events_can_be_reviewed(client):
    oid = new_org(client)
    account_id = upload(client, oid, backup()).json()["exchange_account"]["id"]
    target = next(e for e in events(client, oid, account_id) if e["review_status"] == "unreviewed")
    response = client.patch(f"/organizations/{oid}/exchange-events/{target['id']}",
                            json={"classification": "acquisition", "review_status": "reviewed"})
    assert response.status_code == 200 and response.json()["review_status"] == "reviewed"


def test_exact_decimals_from_json_numbers():
    from app.legacy.apna import dec
    assert dec(0.1) == Decimal("0.1")
    assert dec(42000.12) == Decimal("42000.12")
    assert dec(1e-7) == Decimal("1E-7")
    assert dec(12) == Decimal(12)
    assert dec("1,234.5") == Decimal("1234.5")
    assert dec(float("nan")) is None and dec(True) is None and dec("abc") is None
    assert dec(None) is None and dec("") is None


def test_payload_is_not_mutated_by_import(client):
    oid = new_org(client)
    data = backup()
    before = copy.deepcopy(data)
    upload(client, oid, data)
    assert data == before


def test_reversed_entry_without_its_reversal_is_flagged(client):
    oid = new_org(client)
    data = backup()
    data["journalEntries"] = [e for e in data["journalEntries"] if e["id"] != "J-2"]
    stats = upload(client, oid, data).json()["import_run"]["stats"]
    assert stats["journal_entries_imported"] == 2
    assert any("J-1 is marked reversed, but its reversal is not in this backup" in w for w in stats["warnings"])
