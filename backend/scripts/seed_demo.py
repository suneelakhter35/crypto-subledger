"""Load demo data into a running local API, for trying the frontend.

Usage (API on http://localhost:8000):
    python scripts/seed_demo.py [api_url]

Creates the demo user below (or signs in if it exists), an organization, an exchange
account with a sample Kraken ledger and Coinbase export, and a wallet with a few
blockchain events. For local development only; never point this at a real deployment.
"""
import sys

import httpx

DEMO_EMAIL = "demo@example.com"
DEMO_PASSWORD = "demo-password-not-secret"  # local development only

WALLET = "0x" + "ab" * 20
OTHER = "0x" + "cd" * 20

KRAKEN = '''"txid","refid","time","type","subtype","aclass","asset","wallet","amount","fee","balance"
"LDEMO1","TDEMO1","2024-04-01 10:00:00","trade","","currency","ZUSD","spot / main","-100.0000","0.2600","899.74"
"LDEMO2","TDEMO1","2024-04-01 10:00:00","trade","","currency","XXBT","spot / main","0.0025000000","0","0.0025"
"LDEMO3","SDEMO1","2024-04-02 00:00:00","staking","","currency","DOT.S","spot / main","0.5","0","0.5"
"LDEMO4","WDEMO1","2024-04-03 09:30:00","withdrawal","","currency","XXBT","spot / main","-0.0020000000","0.0000150000","0.000485"
'''

COINBASE = """ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes
cbdemo-1,2024-01-05 10:00:00 UTC,Buy,ETH,0.75,USD,"$2,250.00","$1,687.50","$1,700.00",$12.50,Bought ETH
cbdemo-2,2024-01-20 15:30:00 UTC,Send,ETH,-0.5,USD,"$2,400.00","$1,200.00","$1,200.00",$0.00,Sent to own wallet
cbdemo-3,2024-02-01 08:00:00 UTC,Staking Income,ETH,0.0012,USD,"$2,300.00",$2.76,$2.76,$0.00,
"""


def tx(n: int, **kw):
    base = {"tx_hash": "0x" + f"{n:064x}", "block_number": 19_000_000 + n,
            "block_timestamp": f"2024-01-2{n}T12:00:00Z", "asset_symbol": "ETH", "raw_data": {}}
    return {**base, **kw}


def main(api: str) -> None:
    c = httpx.Client(base_url=api, timeout=30)
    c.post("/auth/register", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    token = c.post("/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD}).raise_for_status().json()["access_token"]
    c.headers["Authorization"] = f"Bearer {token}"

    org = next((o for o in c.get("/organizations").json() if o["name"] == "Demo Books"), None)
    if org is None:
        org = c.post("/organizations", json={"name": "Demo Books", "functional_currency": "USD"}).raise_for_status().json()
    oid = org["id"]

    accounts = {a["label"]: a for a in c.get(f"/organizations/{oid}/exchange-accounts").json()}
    for exchange, label, content in (("kraken", "Kraken main", KRAKEN), ("coinbase", "Coinbase", COINBASE)):
        account = accounts.get(label) or c.post(
            f"/organizations/{oid}/exchange-accounts", json={"exchange": exchange, "label": label}).raise_for_status().json()
        c.post(f"/organizations/{oid}/exchange-accounts/{account['id']}/imports",
               files={"file": (f"{exchange}-demo.csv", content.encode(), "text/csv")}).raise_for_status()

    wallets = c.get(f"/organizations/{oid}/blockchain/wallets").json()
    wallet = next((w for w in wallets if w["address"] == WALLET), None) or c.post(
        f"/organizations/{oid}/blockchain/wallets",
        json={"chain_id": 1, "address": WALLET, "label": "Demo hot wallet"}).raise_for_status().json()
    events = [
        tx(1, tx_type="normal", from_address=OTHER, to_address=WALLET, amount="0.5"),
        tx(2, tx_type="normal", from_address=WALLET, to_address=OTHER, amount="0.1", fee_amount="0.00042", fee_asset="ETH"),
        tx(3, tx_type="normal", from_address=WALLET, to_address=OTHER, amount="0", fee_amount="0.00031", fee_asset="ETH"),
        tx(4, tx_type="erc20", source_event_id="demo-usdc-1", from_address=OTHER, to_address=WALLET,
           asset_symbol="USDC", asset_contract="0x" + "ef" * 20, amount="250"),
    ]
    c.post(f"/organizations/{oid}/blockchain/wallets/{wallet['id']}/events",
           json={"source": "etherscan_api", "events": events}).raise_for_status()
    print(f"Demo data ready. Sign in as {DEMO_EMAIL} (password in this script).")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000")
