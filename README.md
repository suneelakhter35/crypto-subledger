# Crypto SubLedger

An auditable crypto accounting subledger and tax platform.

## Project status
**Foundation scaffold** — architecture and starter services only. No exchange or blockchain integrations are production-ready yet.

## Product goals
- Normalize exchange, wallet, and blockchain activity into canonical crypto events.
- Maintain an immutable, balanced double-entry accounting ledger.
- Reconcile imported activity against source balances.
- Track acquisition lots and calculate realized/unrealized gains.
- Produce configurable financial and jurisdiction-specific tax reports.
- Preserve provenance, pricing inputs, calculation methods, and audit history.

## Technology
- Backend: Python 3.12+, FastAPI, Pydantic, SQLAlchemy 2, Alembic
- Frontend: Next.js, React, TypeScript
- Data: PostgreSQL
- Jobs/cache: Redis + Celery (integration scaffold planned)
- Tests: Pytest
- Local development: Docker Compose

## Quick start
1. Copy `.env.example` to `.env`.
2. Run `docker compose up --build`.
3. API health: http://localhost:8000/health
4. API docs: http://localhost:8000/docs
5. Frontend: http://localhost:3000 (sign in, add wallets and exchange accounts, review imports)

To run the frontend outside Docker, start the API on port 8000 and run `npm install` and `npm run dev` in `frontend/`; see [frontend/README.md](frontend/README.md).

The initial API is intentionally small. The next implementation milestone is the persistent chart of accounts and journal-entry posting service.

## Accounting invariants
- Monetary and quantity values use decimal arithmetic; never binary floats.
- A posted journal entry must balance per functional currency.
- Posted journal lines are immutable; corrections use reversal and replacement entries.
- Every journal entry must carry source/provenance references.
- Book accounting and tax-lot calculations are separate bounded modules.
- Calculations retain policy/version and valuation source metadata.

## Repository map
- `backend/`: API, domain modules, and tests
- `frontend/`: Next.js application
- `docs/`: product, architecture, and accounting specifications
- `infra/`: local infrastructure and container configuration
- `.github/workflows/`: continuous integration

## Important scope note
Tax rules vary by jurisdiction and may change. This software must expose jurisdiction-specific policies and must not present estimates as professional tax advice.
