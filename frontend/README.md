# Frontend

Next.js app for signing in, managing import sources and reviewing imported transactions.

## Run locally

1. Start the API on http://localhost:8000 (see `backend/README.md`).
2. In this folder: `npm install`, then `npm run dev`, and open http://localhost:3000.

The browser only talks to this app. Requests to `/api/*` are proxied to the API set by
`API_URL` (default `http://localhost:8000`; Docker Compose sets `http://api:8000`), so the
API needs no CORS setup.

For sample data, run `python scripts/seed_demo.py` from `backend/` against a local API. It
creates a demo user, an organization, a wallet with a few events and two exchange accounts
with sample CSVs. Local development only.

## Pages

- `/login`: sign in, or create an account when the API allows sign-up.
- `/`: your organizations; create a new one, or import an Apna SubLedger backup
  (see `docs/APNA_BACKUP_IMPORT.md`).
- `/orgs/{id}`: wallets (add, start an Etherscan sync), exchange accounts (add, upload CSV),
  and recent import runs with added, duplicate and rejected counts.
- `/orgs/{id}/review`: the review queue for one source. Filter by status, or by the legs of
  one exchange trade. Each unclassified row shows a suggested classification (dashed
  outline) that is saved only when you approve it; approve rows one at a time or select
  several and approve them together. Reviewed rows can be reopened. Viewers see the queue
  read-only. The Value column shows each row's value in the reporting currency and where the
  price came from; accountants can set or clear a price by hand.
- `/orgs/{id}/pricing`: fetch missing prices from Binance, see what could not be priced and why,
  manage symbol mappings, and look up live prices (see `docs/PRICING.md`).

## Notes

- The session token is kept in `sessionStorage`, so it ends with the browser tab. It also
  expires on the server.
- Amounts are kept as decimal strings and rounded to 8 decimal places for display only;
  hover an amount for its full value.
- API timestamps are shown in UTC.
