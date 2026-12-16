# Apna SubLedger — Reliability update 1.0.1

## Included
- Etherscan V2 account history now paginates through `txlist`, `txlistinternal`, and `tokentx` rather than requesting only the first 1,000 rows.
- Import runs fetch all three data sets before writing records. A failed page does not save a partial sync batch.
- Token event identity uses transaction hash + log index + token symbol; internal traces use trace ID; native transactions use their transaction hash.
- Hashless CSV rows use a content-based fallback fingerprint rather than collapsing into a single empty-hash key.
- Imported events retain raw base-unit value, token decimals, chain ID, confirmation count, sender/recipient, and event identifiers for auditability.
- Gas fees are attached only to outgoing top-level native transactions, not token logs or internal traces.
- New browser installations start with an empty transaction register rather than illustrative demo transactions.

## Important limitations
- This remains a browser-only application. Etherscan API keys are entered into the browser and sent to Etherscan; do not reuse a secret credential. Never enter a seed phrase or private key.
- Imported transactions are still marked `Needs review`. This update does not create balanced journal entries or certify tax calculations.
- Ethereum mainnet (chain ID 1) remains the only supported chain in this UI.
- JavaScript numbers are used for displayed quantities. Raw base-unit strings are retained, but financial calculations still require decimal-safe accounting logic.
- Browser local storage is not a durable accounting database. Keep using the application's JSON export and store backups securely.
- For very large histories, the importer stops at 100 pages per endpoint and asks for a narrower import strategy.

## Installation
Replace only `crypto-subledger-web/assets/app.js` with the updated file from this package. Keep the existing HTML and CSS files. Close and reopen the local dashboard, then test with a small wallet first. Existing browser local-storage data is not deleted or migrated by this source update.
