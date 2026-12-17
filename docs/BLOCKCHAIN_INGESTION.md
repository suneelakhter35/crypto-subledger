# Blockchain ingestion and data integrity

## Scope
This milestone adds an organization-scoped wallet registry and canonical blockchain event register. It accepts normalized events from Etherscan API/CSV adapters, retains the raw source payload, and makes repeated imports idempotent.

## Import contract
- EVM addresses and transaction hashes are validated and normalized.
- Token log events require a log index; internal transfers require a trace index.
- Event identity is wallet + transaction hash + event type + log index / trace index. A top-level normal transaction uses one transaction-level identity.
- Duplicate events already stored or repeated within one batch are skipped and counted.
- Concurrent imports are protected by a database unique constraint; a conflicting concurrent batch returns HTTP 409 for retry.
- Batch size is capped at 500; upstream adapters should paginate.
- Raw source payload is retained for traceability.
- Every event starts in needs_review / unreviewed; ingestion never posts accounting entries automatically.
- Wallet reads and event reads are organization-scoped.

## API
- POST /organizations/{org_id}/blockchain/wallets
- GET /organizations/{org_id}/blockchain/wallets
- POST /organizations/{org_id}/blockchain/wallets/{wallet_id}/events
- GET /organizations/{org_id}/blockchain/wallets/{wallet_id}/events?limit=100&offset=0

## Reliability boundaries
The server can now sync EVM wallets from Etherscan itself (below). It does not yet calculate historical fiat prices, infer ownership of counterparties, classify events automatically, or post journals. Events remain pending review until reconciliation and classification rules exist. Never store wallet private keys or seed phrases. API credentials belong server-side, not in browser localStorage.

## Server-side Etherscan sync
`POST /organizations/{org_id}/blockchain/wallets/{wallet_id}/sync` (accountant or above)
queues a background run and returns `202` with an import run. Poll
`GET .../blockchain/import-runs/{run_id}` for `status` (`queued`, `running`,
`succeeded`, `failed`), per-feed `stats` and `error`.

- **Key stays on the server.** Set `ETHERSCAN_API_KEY`; without it the endpoint returns 503.
  Calls are throttled by `ETHERSCAN_MIN_INTERVAL_SECONDS` (default 0.35 s, the free tier's 3/s)
  and rate-limit or 5xx responses are retried with backoff.
- **Feeds:** `txlist` (normal), `txlistinternal` (internal), `tokentx` (ERC-20). NFT feeds are
  not synced yet. Supported chains: Ethereum, Sepolia, Base, Arbitrum One, Optimism,
  Polygon PoS, BNB Smart Chain, Avalanche C-Chain.
- **Block-cursor paging.** Each request starts at the highest block already seen (inclusive),
  so wallets with more than Etherscan's 10,000-row result window sync completely. Each page is
  committed with the wallet's per-feed cursor, so a failed run keeps its progress and the next
  run resumes from the cursor.
- **Raw records.** Every provider row is stored in `raw_source_records` (minus the volatile
  `confirmations` field) with a SHA-256 of its payload. A changed payload for the same event is
  stored as a new version, never overwritten. Events link to their raw record and import run.
- **Token transfer identity.** Etherscan's `tokentx` rows have no `logIndex`, so a transfer is
  identified by transaction hash, token contract, sender, recipient and raw value, plus an
  ordinal among identical transfers in the same transaction (`source_event_id`).
- **Fees and failures.** Gas (`gasUsed x gasPrice`) is attached only to normal transactions sent
  by the wallet. Failed transactions record zero value but keep the fee. L2 data/L1 fees that
  Etherscan does not report in these fields are not included.
- **Rejected rows.** Rows that cannot be normalized (bad values, over 24 token decimals, amounts
  of 10^14 or more) are kept as raw records, counted as `rejected`, and sampled in `stats`.
- A run with no progress for 30 minutes is marked failed so a crashed run cannot block the wallet.
  Runs execute in the API process for now; a job queue (Celery/Redis) is planned.

## Review
`PATCH /organizations/{org_id}/blockchain/events/{event_id}` (accountant or above) sets
`classification` (`needs_review`, `transfer_in`, `transfer_out`, `self_transfer`,
`acquisition`, `disposal`, `trade`, `income`, `fee`, `spam`, `ignore`), `review_status`
(`unreviewed` or `reviewed`) and `review_note`. An event must be classified before it can be
marked reviewed. Each change is written to the audit log with its previous values. Event lists
accept `review_status` and `classification` filters.
