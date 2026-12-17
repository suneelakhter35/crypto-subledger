# Pricing

Values imported transactions in the organization's reporting currency, using Binance public market
data. This ports the pricing of Apna SubLedger (`crypto-subledger-web/assets/app.js`:
`binanceHistoricalPrices`, `binanceCurrentPrice`, `priceMissingTransactions`, `fetchLivePrices`) to
the server, with the same pair rules.

No API key is used or stored. Only Binance's public `klines` and `ticker/price` endpoints are called,
and only market symbols and dates are sent.

## What gets a price

An event needs a price when all of these hold:

- it is a blockchain event or an exchange event with an amount above zero;
- it is not classified `spam` or `ignore`;
- it has no stored valuation in the reporting currency;
- for exchange events: the import did not already give it a price in the reporting currency.
  Those import prices are used as they are and shown as "from import".

## Historical prices (Fetch missing prices)

`POST /organizations/{id}/pricing/fetch-missing?max_assets=20` (accountant or above)

- The price is the **close of the Binance daily candle** for the event's **UTC date**, as Apna did.
- Events of today (UTC) wait: the day's candle is not final until it closes.
- Events are grouped by asset. Each call handles up to `max_assets` assets (most events first) and
  reports `assets_remaining`. The Pricing page keeps calling until none remain.
- Closed daily candles are cached in `market_prices` and shared by all organizations. A day that is
  cached is never fetched again. Today's open candle is never cached.
- Each priced event gets an `event_valuations` row: unit price, currency, the candle date and the
  pair used, e.g. `Binance daily close ETHUSDT, 2024-01-21 (UTC)`. Events are not changed.
- Assets that cannot be priced are listed with the reason and the dates affected.
- Each run writes a `pricing.fetched` audit event with its counts.

### Pair rules (same as Apna SubLedger)

Supported reporting currencies: USD, PKR, EUR, GBP, CAD, AUD.

| Reporting currency | Pairs tried |
| --- | --- |
| Same as the asset | 1 |
| USD | USD and USDT are 1 USD. Otherwise `BASEUSDT`, then `BASEUSDC`, then `BASEFDUSD` |
| Other | `BASEQUOTE` directly. Otherwise through USDT: (`BASEUSDT` or `BASEUSDC`) ÷ `QUOTEUSDT`, or × `USDTQUOTE` when only that pair exists |

A pair Binance does not list (error -1121) moves on to the next one. Other errors (network, rate
limit after retries, HTTP 451) are reported for that asset, and the run continues with the others.

`BINANCE_API_URL` changes the host, e.g. `https://data-api.binance.vision` where `api.binance.com`
is blocked (HTTP 451).

## Which Binance asset prices an asset

- **A ticker** is priced as the Binance asset of the same name, if it is 2–20 letters or digits.
- **A ticker with non-ASCII characters** (e.g. a Cyrillic `Е` in `ЕTH`) is never assumed to be the
  asset it looks like. The failure lists the code points (`U+0415`). It needs an explicit mapping.
- **An on-chain token** (an event with a contract address) is priced only through a mapping of its
  contract: `token:<chain id>:<contract>`. Anyone can deploy a token whose ticker is `USDC`, so the
  ticker is not trusted. This rule is new; Apna only had tickers.

Mappings are per organization (`/pricing/mappings`, GET/POST/DELETE; writes need accountant or
above and are audit-logged). A mapping cannot be edited; delete it and add it again. Deleting a
mapping keeps the prices already fetched with it.

Apna SubLedger's `settings.binanceSymbols` mappings are created when a backup is imported. For
backups imported before pricing existed, `POST /pricing/mappings/from-apna` (the "Add the mappings
from my Apna SubLedger backup" link) creates them from the stored settings. Existing mappings are
not changed.

## Manual prices

`PUT /organizations/{id}/valuations/{blockchain|exchange}/{event_id}` with
`{"unit_price": "2500.5", "note": "OTC quote"}` sets a price by hand. It also overrides a price
that came with the import. `DELETE` on the same path removes a fetched or manual price, so the event
can be fetched again. Both are audit-logged with the price before and after.

## Reading values

Event lists (`/blockchain/wallets/{id}/events`, `/exchange-accounts/{id}/events`) include
`valuation`: `unit_price`, `value` (amount × unit price), `currency`, `method`
(`import`, `market` or `manual`), `source`, `price_date` and `note`. It is `null` when there is no
price.

`GET /pricing/status` lists the counts and the assets still waiting for a price.

## Live prices

`GET /pricing/live` returns current Binance prices for the tickers in the organization (or
`?assets=BTC,ETH`). They are shown only, not stored, and cached for a minute.

## Not yet ported

- Fees paid in crypto are not valued yet (Apna flagged them as needing a price).
- Journal entries are not created from valuations; that comes with auto-posting.
