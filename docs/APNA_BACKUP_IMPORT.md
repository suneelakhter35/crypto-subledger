# Importing an Apna SubLedger backup

Apna SubLedger (`crypto-subledger-web/`) keeps everything in one browser's local storage.
This import moves that workspace into the server-backed app so it is no longer tied to one
browser, and so features ported from Apna work on your existing data.

Apna SubLedger itself is not changed by this. Keep using it for anything the new app does
not do yet.

## How to import

1. In Apna SubLedger, open **Import / Export** and click **Download JSON backup**
   (`apna-subledger-backup.json`).
2. In the new app, on the Organizations page, use **Import from Apna SubLedger** and choose
   that file. The browser reads it first and shows what is in it; nothing is sent yet.
3. Pick where it goes:
   - **a new organization**, named and given the currency from the backup's settings, or
   - **an existing organization** that uses the same currency, where you are owner or admin.
     If an organization with the backup's name and currency exists, it is chosen for you.
4. Click **Import backup**. The whole file imports, or nothing does.

API: `POST /organizations/{id}/apna-backup` (multipart `file`, owner or admin, 50 MB limit).

## What goes where

| In the backup | In the new app |
|---|---|
| `transactions` | Events in one account named after the backup's organization, of kind "Apna SubLedger import", shown on Sources and in the review queue |
| `status: "Reviewed"` | Review status reviewed, note "Reviewed in Apna SubLedger" |
| `type` | Event type and classification: Buy → acquisition, Sell → disposal, Deposit → transfer in, Withdrawal → transfer out, Transfer → self-transfer (in when `to` is the row's own wallet), Reward → income, Fee → fee |
| `qty`, `price`, `priceCurrency` | Amount, price and price currency, as exact decimals. A row without a currency is USD, as in Apna. A zero price is left empty (unpriced) |
| `fee`, `feeCurrency` / `feeAsset` | Fee amount and fee asset (a fiat code or a crypto ticker) |
| `txHash`, `source`, `wallet`, `notes` | External id, source type (`manual` when Apna had none), and description |
| `accounts` | Chart of accounts. Codes that already exist are kept as they are |
| `journalEntries` | Posted journal entries numbered `APNA-<id>`. Entries Apna marked "Reversed" were posted and then reversed: both the original and its reversal are imported, and linked |
| `wallets` (EVM networks) | Wallets on Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB Smart Chain or Avalanche C-Chain |
| `settings.currency` | Must equal the organization's currency |
| `settings.binanceSymbols` | Created as price mappings (see `docs/PRICING.md`); existing mappings are kept |
| `settings` (cost-basis method, jurisdiction, tax year, report range) | Kept with the import and listed in the summary, for when tax is ported |

Every transaction, account, wallet profile, journal entry and the settings are also stored
unchanged as raw records under the import, so nothing in the backup is lost, including
fields the new app does not use yet (category, reconciled, from/to, chain ids, token contracts,
balance-check snapshots).

## Checks and limits

- The file gets the same structural checks as Apna's own restore (`assets/integrity.js`).
- A transaction with an unreadable date, asset or quantity is reported and skipped; the rest
  import.
- A journal entry that does not balance (in cents, as Apna computes them), uses an account
  code not in the chart, or has a status other than Posted/Reversed is reported and skipped.
- A journal entry dated in a **closed period** stops the whole import. Reopen the period or
  import into another organization.
- **Bitcoin and Solana** wallet profiles are kept as raw records only; this app does not sync
  those networks yet. Their imported transactions are imported like any other.
- Importing again (the same or a newer backup) skips what is already there. A transaction
  that changed in Apna since the last import is counted as "changed since last import"; its
  new version is stored as a raw record, but the event already here is not rewritten.
- History imported from Apna lives in the Apna account. If you also add one of those
  wallets here and run an Etherscan sync, the same on-chain activity is imported again under
  the wallet. Review one of the two, not both, until a combined transaction register exists.
- Downgrading the database past migration `0007_apna_backup_import` deletes the Apna accounts
  with their events, raw records and import runs. Journal entries, accounts and wallets the
  import created are ordinary rows and stay.
