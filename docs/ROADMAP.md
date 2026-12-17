# Delivery Roadmap

## Milestone 0 — Repository foundation
- [x] Product and architecture specification
- [x] Starter FastAPI service
- [x] Starter Next.js dashboard
- [x] Decimal and balanced-journal domain primitives
- [x] Unit tests and Docker Compose scaffold
- [x] Connect GitHub repository and push initial scaffold

## Milestone 1 — Persistent accounting core
- [x] SQLAlchemy models and initial Alembic migration
- [x] Organization records and organization-scoped account/journal queries
- [x] Chart of accounts CRUD foundation
- [x] Journal entry and line persistence
- [x] Balanced posting validation and reversal workflow
- [x] Trial balance endpoint and API tests
- [x] Authentication, authorization, and hardened tenant isolation
- [x] Period close controls and immutable audit-event history

## Milestone 2 — Import pipeline
- [x] CSV import framework (Coinbase, Binance statement and trades, Kraken ledger, generic)
- [x] Raw source record storage (Etherscan)
- [x] Canonical crypto event schema (classification set for blockchain events)
- [x] Idempotency and deduplication
- [x] Import review interface (sign-in, sources with sync and CSV upload, review queue)
- [x] Server-side Etherscan sync with resumable block cursors
- [x] Import Apna SubLedger browser backups (transactions, review status, chart of accounts, journal entries, EVM wallets)

## Milestone 3 — Valuation and reconciliation
- [x] Price provider abstraction (Binance daily closes and live prices, shared cache)
- [x] Valuation snapshots (per-event valuations: market, manual, or from the import)
- [ ] Wallet/exchange balance snapshots
- [ ] Reconciliation exceptions and workflow

## Milestone 4 — Cost basis
- [ ] Tax lots
- [ ] FIFO engine and test fixtures
- [ ] HIFO/LIFO and specific identification
- [ ] Disposal and gain/loss reports

## Milestone 5 — Tax and reporting
- [ ] Jurisdiction policy interface
- [ ] Tax classification rules
- [ ] Financial reports
- [ ] Tax exports and audit explanations

## Milestone 6 — Integrations and production hardening
- [ ] Exchange connectors
- [ ] Blockchain indexer adapters
- [ ] DeFi event support
- [ ] RBAC, security review, observability, backups
