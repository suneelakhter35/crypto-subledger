# Exchange CSV import

Exchange history arrives as CSV exports. Each export is uploaded to an **exchange account**
and becomes raw records plus canonical **exchange events**, which are reviewed like
blockchain events.

## API
- `POST /organizations/{org}/exchange-accounts` with `{"exchange": "coinbase" | "binance" | "kraken" | "other", "label"}` (accountant or above)
- `GET /organizations/{org}/exchange-accounts`
- `POST /organizations/{org}/exchange-accounts/{id}/imports`: multipart upload, field `file`, up to 20 MB / 100,000 rows. Returns the finished import run.
- `GET /organizations/{org}/exchange-accounts/{id}/imports`
- `GET /organizations/{org}/exchange-accounts/{id}/events?review_status=&classification=&asset=&group_ref=`
- `PATCH /organizations/{org}/exchange-events/{id}`: same review body as blockchain events.

## Supported exports
The account's exchange decides which formats are tried. The header row is found
automatically, so preamble lines (as in Coinbase exports) are skipped.

| Format | Required columns | Row becomes |
|---|---|---|
| `coinbase` | Timestamp, Transaction Type, Asset, Quantity Transacted | one movement with price and fee in the price currency |
| `binance_statement` | UTC_Time, Operation, Coin, Change | one signed movement; rows of a trade share a timestamp, used as `group_ref` |
| `binance_trades` | Date(UTC), Pair/Market, Side/Type, Price, Executed/Amount | base leg, quote leg and fee leg, sharing `group_ref` |
| `kraken_ledger` | txid, refid, time, asset, amount | one movement, plus a fee leg when `fee` > 0; `refid` is `group_ref` |
| `generic` (`other`) | date/timestamp/time, asset/coin/symbol, quantity/amount | one movement; optional type, price, currency, fee, fee_asset, id, notes |

Kraken asset codes are normalized (`XXBT` to `BTC`, `ZUSD` to `USD`, staking suffixes like
`DOT.S` to `DOT`); the original code is kept in `source_asset`. Fiat legs are kept, because
they are the other side of a trade.

## Canonical event
Every event is a single-asset movement: `occurred_at` (UTC), `event_type` (`buy`, `sell`,
`trade`, `conversion`, `deposit`, `withdrawal`, `fee`, `reward`, `transfer`, `other`),
`direction` (`in`/`out`), `asset`, a non-negative `amount`, optional `price` and
`price_currency`, optional `fee_amount` and `fee_asset`, `external_id`, `group_ref`, the
exchange's own type text (`source_type`), and links to its raw record and import run.
Amounts are parsed as exact decimals; currency symbols, thousands separators,
parentheses for negatives and amounts with an asset suffix (`0.5BTC`) are understood.

## Idempotency
- A row's key is the exchange's id when the export has one (Coinbase `ID`, Kraken `txid`).
- Otherwise it is a SHA-256 of the row's identifying columns plus an ordinal among identical
  rows in the file, so two genuinely identical rows are both kept, and re-exporting an
  overlapping date range does not create duplicates. (If an export boundary splits a set
  of identical rows, the ordinals can shift; review those.)
- Each leg's event key is `format:row key:leg`. Re-uploading a file inserts nothing.
- Each CSV row is stored as a raw record with a payload hash; the run's stats include the
  file's SHA-256, size and name.

## Errors
- A file with no recognizable header for the account's exchange is rejected (422) and
  nothing is stored. The message lists the expected columns.
- Rows that cannot be read (bad date, non-numeric amount, amounts of 10^14 or more, unknown
  trade side) are stored as raw records, counted as `rejected`, and listed with their line
  numbers in `rejected_samples`.
- A file is imported in one transaction: it lands completely or not at all.
