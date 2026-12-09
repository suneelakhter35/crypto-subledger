# Backend

## Local development
Run from this directory:

```bash
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export DATABASE_URL="postgresql+psycopg://crypto:change-me@localhost:5432/crypto_subledger"
alembic upgrade head
uvicorn app.main:app --reload
```

For tests, run `pytest -q`. The ledger API tests use an isolated in-memory SQLite database.

## API outline
- `POST /organizations`
- `POST /organizations/{organization_id}/accounts`
- `GET /organizations/{organization_id}/accounts`
- `POST /organizations/{organization_id}/journal-entries`
- `POST /organizations/{organization_id}/journal-entries/{entry_id}/post`
- `POST /organizations/{organization_id}/journal-entries/{entry_id}/reverse`
- `GET /organizations/{organization_id}/trial-balance`

This milestone is an early backend foundation. Authentication, authorization, period locks, and production-grade audit controls are still pending.
