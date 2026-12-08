# Architecture

## Initial approach
Start as a modular monolith. Keep accounting, ingestion, valuation, reconciliation, tax, and reporting as bounded modules with explicit interfaces. Split services only when scale or operational ownership justifies it.

## Logical components
- **API**: FastAPI endpoints, authentication, request validation.
- **Identity and tenancy**: organizations, memberships, roles, tenant-scoped queries.
- **Ingestion**: CSV and connector adapters; raw payload retention and idempotency.
- **Canonical events**: normalized economic events independent of vendor schemas.
- **Accounting**: chart of accounts, journal generation, posting, reversals, periods.
- **Valuation**: timestamped price observations and policy-driven valuation.
- **Reconciliation**: source snapshots versus calculated balances.
- **Tax lots**: acquisition/disposal matching and holding-period tracking.
- **Tax policy**: jurisdiction-specific classification and calculations.
- **Reporting**: ledger, trial balance, financial statements, tax exports.
- **Workers**: asynchronous imports, pricing, and report generation.

## Data principles
1. Store raw inputs and never silently overwrite source evidence.
2. Use decimal/numeric types for all monetary and token quantities.
3. Make imports idempotent.
4. Keep book accounting separate from tax calculations.
5. Record policy versions and valuation provenance.
6. Enforce tenant isolation at the persistence and service layers.
7. Posted accounting entries are immutable; correct them with reversals.

## Deployment
Docker Compose provides local PostgreSQL, Redis, API, and frontend services. Production deployment must add managed secrets, TLS, backups, monitoring, rate limits, and security review.
