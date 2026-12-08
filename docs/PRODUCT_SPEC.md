# Crypto SubLedger — Product Specification

## 1. Product vision
Build an auditable crypto accounting subledger and tax platform for individuals, businesses, accountants, and finance teams. The product combines transaction normalization, double-entry accounting, reconciliation, cost-basis tracking, and jurisdiction-configurable tax reporting.

## 2. Primary users
- Individual investor: imports exchange and wallet activity and reviews gains.
- Accountant: reviews client books, exceptions, reconciliations, and audit evidence.
- Business finance team: closes periods, posts journals, and produces financial statements.
- Administrator: manages organizations, users, integrations, and access.

## 3. Functional requirements
### Ingestion
- Support CSV imports before exchange API automation.
- Store raw source payloads and import metadata.
- Deduplicate using source-specific stable identifiers and idempotency keys.
- Track import status, parsing errors, and reprocessing history.

### Canonical transaction model
- Represent trades, deposits, withdrawals, transfers, fees, rewards, staking, income, swaps, bridges, and adjustments.
- Preserve chain, transaction hash, log/event index, timestamp, wallet/account, asset, quantity, counterparty, and source reference where available.
- Keep raw events separate from classified accounting events.

### Accounting
- Maintain a configurable chart of accounts.
- Generate balanced double-entry journal entries.
- Support asset quantity subledger and functional-currency valuation.
- Enforce period controls, reversals, approval metadata, and audit trail.
- Produce general ledger, journal listing, and trial balance.

### Cost basis and tax
- Maintain acquisition lots with quantity, basis, acquisition date, source, and holding-period attributes.
- Support configurable matching methods (FIFO, LIFO, HIFO, specific identification where legally appropriate).
- Separate tax classification and tax calculations from book accounting.
- Version jurisdiction rules and valuation policies.
- Explain every result with source transactions and lot-matching details.

### Reconciliation
- Compare imported source balances against internal balances at a timestamp/block height.
- Identify missing, duplicated, pending, and misclassified activity.
- Track resolution status and reviewer.

### Reporting
- Portfolio and asset balances.
- General ledger and trial balance.
- Income statement and balance sheet where applicable.
- Realized and unrealized gains.
- Jurisdiction-specific tax exports.

## 4. Non-functional requirements
- Tenant isolation and role-based access.
- Encryption in transit and at rest (deployment responsibility).
- Secrets never committed to source control.
- Structured logs and correlation IDs.
- Idempotent ingestion and retry-safe jobs.
- Reproducible calculations and versioned policies.
- Automated unit, integration, and regression tests.
- Backups, retention, and disaster recovery plan.

## 5. Explicit non-goals for MVP
- Custody or signing transactions.
- Sending trades or moving user funds.
- Treating market-price estimates as authoritative without provenance.
- Claiming tax compliance in every jurisdiction.

## 6. MVP acceptance criteria
1. A user can import a documented CSV format and inspect parsed rows.
2. Duplicate imports do not duplicate canonical events.
3. Supported events generate balanced journal entries.
4. Trial balance debits equal credits per functional currency.
5. Acquisition lots and disposals reproduce a documented cost-basis example.
6. A user can trace a report figure back to journal lines and source records.
