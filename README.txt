APNA SUBLEDGER — LOCAL CRYPTO ACCOUNTING WEB APP
No Docker required. Open index.html in Chrome/Edge, or use VS Code + optional Live Server.

PAGES
- Dashboard and Transactions
- Wallets, Pricing, Assets, and Categories
- Import / Export (exchange and Etherscan CSV import, multi-network EVM, Bitcoin and Solana sync, CSV export, JSON backup/restore)
- Reports, General Ledger, Crypto Tax, Chart of Accounts, and Settings

EXCHANGE CSV IMPORT
1. Download your transaction history CSV from Coinbase, Binance, or Kraken.
2. In Import / Export, select the exchange format and choose the downloaded file.
3. Generic normalized CSV files should include date, asset, type, quantity and optional price, currency, fee, and transaction ID columns.
4. Review all imported records. Conversions, paired trade legs, non-reporting-currency quotes, fees, and missing prices may require manual correction.

No exchange API integration is configured; the app never asks for exchange passwords or API secrets.

ETHERSCAN CSV IMPORT
1. Open Etherscan for your address.
2. Export the relevant transaction list as CSV (normal transactions or ERC-20 token transfers).
3. In Apna SubLedger > Import / Export, select the network, choose the CSV and click Import Etherscan CSV.
4. Review imported records. Imported unit prices are set to zero until you fetch historical prices or enter them manually.

PUBLIC WALLET SYNC
1. Create an Etherscan API key in your Etherscan account's API Dashboard.
2. Open Import / Export, choose an EVM network, and enter your public EVM address and API key.
3. Click Sync selected EVM wallet and review imported records.

EVM history is read from the Etherscan API V2 endpoint for Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB Smart Chain, or Avalanche C-Chain. It requests normal transactions, internal transactions and ERC-20 transfer events. API rate limits apply.
Bitcoin sync uses public address history from mempool.space and stops at 1,000 transactions. Solana sync uses the public mainnet RPC and checks up to the latest 100 confirmed transactions. RPC availability, provider rate limits, and incomplete history may apply. SPL token assets are labeled by mint address.
For all syncs, use public addresses only. No wallet signing or private-key operations are performed.

HISTORICAL PRICES
1. Open Pricing and fetch missing historical prices after importing or syncing.
2. The app requests CoinGecko daily historical snapshots for the configured asset ID and reporting currency.
3. Current prices are fetched on demand for estimated net holdings. CoinGecko ID mappings can be reviewed and customized in Pricing.
4. Historical endpoints may require a Demo API key and are subject to API-plan limits. The optional key is used for that request only.
5. Tickers can be ambiguous and historical snapshots are at 00:00 UTC. Confirm each ID and price before using summaries or tax calculations.

US TAX WORKPAPER
1. In Settings, set Tax jurisdiction to US, USA, or United States, and set reporting currency to USD.
2. Open Crypto Tax and select the tax year.
3. Review the selected-cost-basis capital-disposition estimate and recorded Reward income candidates. Export the CSV workpaper for review.
4. Confirm every classification, acquisition date, USD value, fee, and basis with your records and a tax professional.

The workpaper estimates short- and long-term results from the transaction history and treats recorded Reward entries as ordinary-income candidates. It is not Form 8949, Schedule D, or a filed tax return. Lots use recorded account IDs; basis continuity is estimated only for matched same-hash wallet transfers with matching asset/event and near-equal quantity, with transfer lot allocation following acquisition order. Exact-lot identification, unmatched transfer basis allocation, 1099-DA reconciliation, crypto-paid fee dispositions, and tax owed are not implemented. Do not file the CSV as-is.

SECURITY
- Only enter public wallet addresses and API keys for the named data providers.
- Never enter a wallet seed phrase, private key or exchange password.
- Etherscan and CoinGecko API keys are not written to this app's localStorage. They are cleared from their forms after use, but remain visible to the browser while the page is open; use this local prototype only on a trusted PC.
- Do not publish your API key or commit it to GitHub.

DATA / ACCOUNTING LIMITATIONS
- Imported transactions are stored in this browser's localStorage.
- Imports are deduplicated by transaction/source identifiers where available.
- Imported transaction values may be missing or denominated in a quote currency other than the reporting currency. CoinGecko pricing is on-demand; review every imported and fetched value before financial or tax use.
- EVM sync imports native, internal, and ERC-20 activity. Bitcoin sync summarizes address-level net movements. Solana sync checks recent native and SPL balance changes; token symbols, swaps, NFTs, DeFi activity, bridge matching, and full semantic decoding are not implemented.
- Exchange CSV layouts vary by export. Imported trade/conversion legs are not automatically paired, and CSV imports do not replace reconciliation against the exchange's official account statement.
- Crypto Tax matches explicitly recorded Sell transactions to Buy, Reward and Deposit lots using the selected method. Deposits have unknown basis unless entered as a Buy or Reward or matched to a qualifying wallet transfer. Same-hash transfers between recorded accounts can carry lots forward; unmatched withdrawals/transfers and crypto-paid fee dispositions need review.
- Use Edit in the Transactions register to correct imported classifications and enter reviewed prices. Only classify a withdrawal as Sell if it was actually a disposal; self-transfers should remain transfers/withdrawals.
- Sale proceeds and lot basis require positive prices in the reporting currency. Manual fiat fees use the reporting currency; crypto-denominated fees are recorded in their asset units and are not converted into fiat proceeds/basis or tax dispositions.
- Legacy transactions without currency metadata are assumed to be USD. Changing reporting currency does not convert saved prices or fees.
- Tax results are estimates, not tax advice or a tax filing. The US workpaper is limited as described above; other jurisdictions do not receive jurisdiction-specific calculations. Review transaction classifications, transfer history, valuations and cost basis with a qualified tax professional.
- General Ledger automatically posts balanced entries for valued buys, complete-basis sells, rewards and valued crypto-fee transactions. It preserves reversals and shows a trial balance.
- Deposits, withdrawals, transfers, missing-price records, unvalued fees, and sells without complete cost basis stay pending until their account mapping or valuation can be reviewed. Auto-posting does not guess how wallet movements should be classified.
- The journal engine uses the starter chart of accounts and reporting currency. Review mappings and balances with an accountant; this prototype is not certified accounting software.
- Etherscan data can show movements, not necessarily taxable income/disposals; manual review and classification are required.
- Browser CORS/network restrictions may prevent direct API calls in some environments. If that occurs, we can switch the sync request through a small local Python connector without Docker.

BACKUP
Use Import / Export > Download JSON backup regularly. Data does not sync to GitHub or another computer.
