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

For tests, run `pytest -q`. By default they use an in-memory SQLite database. Two
optional variables point them at real databases, each of which must be dedicated to tests:

- `TEST_DATABASE_URL`: run the whole suite against this database (for example
  PostgreSQL). Every test creates and drops all tables.
- `MIGRATION_TEST_DATABASE_URL`: run the Alembic migrations up and down from scratch,
  checking the `entry_date` backfill and the audit-log triggers.

The row-lock tests only run on PostgreSQL. CI runs the suite on both SQLite and PostgreSQL 16.

## Authentication
Every route except `/health`, `/` and `/auth/register|login` needs an
`Authorization: Bearer <token>` header.

1. `POST /auth/register` with `{"email", "password"}` (password: 12+ characters).
2. `POST /auth/login` returns `access_token` and `expires_at`.
3. `POST /auth/logout` revokes the token; `GET /auth/me` returns the signed-in user.

Tokens are random opaque secrets; only their SHA-256 digest is stored, so they can be
revoked server-side. Passwords are hashed with scrypt. Settings:

| Variable | Default | Meaning |
|---|---|---|
| `AUTH_TOKEN_TTL_HOURS` | `12` | Token lifetime |
| `AUTH_ALLOW_SIGNUP` | `true` | Set to `false` to close self-service registration |

## Tenancy and roles
Whoever creates an organization becomes its `owner`. Every `/organizations/{id}/...`
route checks the caller's membership in that organization. Non-members get **404**, the
same response as a missing organization, so IDs cannot be probed across tenants.

| Role | Read | Accounts, journals, wallets, imports | Manage members |
|---|---|---|---|
| `viewer` | yes | no (403) | no |
| `accountant` | yes | yes | no |
| `admin` | yes | yes | yes, up to `admin` |
| `owner` | yes | yes | yes, including owners |

Nobody can grant a role above their own or change a member who outranks them, and an
organization always keeps at least one owner.

## Period close
Journal entries carry an `entry_date` (accounting date; defaults to today in UTC).
Admins and owners define non-overlapping periods and close them.

- A period cannot be closed while draft entries are dated inside it.
- While closed, nothing dated inside it can be created, posted or reversed into it.
  Correct a closed-period entry with a reversal dated in an open period
  (`POST .../reverse` with `{"entry_date": "..."}`).
- Reopening needs a written reason, which goes into the audit log.
- Posting and closing the same period are serialized with row locks on PostgreSQL.

## Audit log
Every change made through the API (organizations, members, accounts, journal entries,
periods, wallets and imports) writes an audit event with actor, action, entity and
details. The event is written in the same transaction as the change, so a failed request
leaves no event. Events are append-only: the ORM refuses updates and deletes, and database
triggers (SQLite and PostgreSQL) block `UPDATE`, `DELETE` and, on PostgreSQL, `TRUNCATE`.
Accountants and above can read the log; viewers cannot.

## API outline
- `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`
- `POST /organizations`, `GET /organizations` (your memberships), `GET /organizations/{organization_id}`
- `GET|POST /organizations/{organization_id}/members`
- `PATCH|DELETE /organizations/{organization_id}/members/{membership_id}`
- `POST /organizations/{organization_id}/accounts`
- `GET /organizations/{organization_id}/accounts`
- `POST /organizations/{organization_id}/journal-entries`
- `POST /organizations/{organization_id}/journal-entries/{entry_id}/post`
- `POST /organizations/{organization_id}/journal-entries/{entry_id}/reverse`
- `GET /organizations/{organization_id}/trial-balance`
- `GET|POST /organizations/{organization_id}/periods`
- `POST /organizations/{organization_id}/periods/{period_id}/close`
- `POST /organizations/{organization_id}/periods/{period_id}/reopen` (body: `{"reason"}`)
- `GET /organizations/{organization_id}/audit-events?entity_type=&entity_id=&action=&limit=&offset=`
- Blockchain wallets, event import, Etherscan sync (`POST .../wallets/{id}/sync`,
  `GET .../import-runs`) and event review (`PATCH .../blockchain/events/{id}`):
  see `docs/BLOCKCHAIN_INGESTION.md`. Sync needs `ETHERSCAN_API_KEY` on the server.
- Exchange accounts, CSV uploads and exchange event review: see `docs/EXCHANGE_CSV_IMPORT.md`.
- Importing an Apna SubLedger browser backup: see `docs/APNA_BACKUP_IMPORT.md`.
- Pricing events from Binance, symbol mappings and manual prices: see `docs/PRICING.md`.

## Upgrading an existing database
Migration `0003_auth_tenant_isolation` adds users, memberships and tokens. Organizations
created before it have no members, so no one can reach them through the API until an
owner membership row is inserted for each.

## Not yet done
Login rate limiting / lockout, password reset, email verification, SSO, and audit events
for sign-in activity. Audit events are not yet tamper-evident (no hash chain), and anyone
with database superuser access can still drop the triggers.
