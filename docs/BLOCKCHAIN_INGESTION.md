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
This API accepts normalized provider events; it does not yet call Etherscan itself, calculate historical fiat prices, infer ownership of counterparties, classify tax events, or post journals. Events remain pending review until reconciliation and classification rules exist. Never store wallet private keys or seed phrases. API credentials belong server-side, not in browser localStorage.
