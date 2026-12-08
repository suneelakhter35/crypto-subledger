# Delivery Roadmap

## Milestone 0 — Repository foundation
- [x] Product and architecture specification
- [x] Starter FastAPI service
- [x] Starter Next.js dashboard
- [x] Decimal and balanced-journal domain primitives
- [x] Unit tests and Docker Compose scaffold
- [x] Connect GitHub repository and push initial scaffold

## Milestone 1 — Persistent accounting core
- [ ] SQLAlchemy models and Alembic migrations
- [ ] Organization and tenant scoping
- [ ] Chart of accounts
- [ ] Journal entry and line persistence
- [ ] Atomic posting and reversal workflow
- [ ] Trial balance endpoint and tests

## Milestone 2 — Import pipeline
- [ ] CSV import framework
- [ ] Raw source record storage
- [ ] Canonical crypto event schema
- [ ] Idempotency and deduplication
- [ ] Import review interface

## Milestone 3 — Valuation and reconciliation
- [ ] Price provider abstraction
- [ ] Valuation snapshots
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
