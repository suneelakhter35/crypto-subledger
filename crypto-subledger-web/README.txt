APNA SUBLEDGER — LOCAL CRYPTO ACCOUNTING WEB APP
No Docker required. Open index.html in Chrome/Edge, or use VS Code + optional Live Server.

PAGES
- Dashboard and Transactions
- Wallets, Pricing, Assets, and Categories
- Wallet Sync (pull a wallet's full history from the block explorer, compare balances, fix differences, remove fake tokens; Bitcoin and Solana sync)
- Import / Export (3-step file import, CSV export, JSON backup/restore)
- Reports, General Ledger, Crypto Tax, Chart of Accounts, and Settings

WALLETS (sidebar > Wallets)
Blockchain wallets have a public address. Press + Add wallet, choose the network, paste the address, then open the wallet and press Sync transactions.
Imported wallets are exchange accounts or your own records. Press + Add wallet > Imported wallet, choose the source and main coin, name it, then open it and press Import file.
Opening a wallet shows its balances and only its own transactions.

IMPORT A FILE (Wallets, or Import / Export)
1. Choose a template and a wallet: our own template, a block-explorer export (Etherscan, BscScan...), Coinbase, Binance, Kraken Ledgers, Kraken Trades, or another CSV.
2. Upload the CSV. The template can be downloaded in this step. Excel files must be saved as CSV first.
3. Check which column is which and look at the preview, then import. Rows that cannot be used are counted with the reason.
Dates without a time zone are read as UTC. Rows already in the wallet are skipped, so a longer export of the same account can be imported again. For Kraken use Ledgers or Trades for a wallet, not both. Cash rows are left out. Review imported records: conversions, prices in another currency and fees paid in a coin may need manual correction.
Block-explorer files: export every tab you use (Transactions, Internal Transactions, Token Transfers, NFT Transfers) and add them together.

BALANCES, LABELS AND GAIN / LOSS (Transactions, or an opened wallet)
Opening and closing balance: coins held at the start and end of the chosen dates x the price on that day. Without a From date the opening balance is zero. "Balances by coin" shows the quantities. Net cash flow: what came in less what went out and fees, at the price of each transaction. These follow the wallet, coin and date filters only. "Update prices" fetches missing prices from Binance.
Which coin is it: a coin is known by its network and contract, not by its symbol. Only the network coin and official contracts show a plain name such as ETH or USDC; any other token shows part of its contract, such as ETH (0x1234…abcd), and never joins the real coin's balance or takes its price.
Fake tokens: tokens that imitate a known coin, use look-alike characters, links or bait words, or show sends this wallet never signed are left out of every total. A token the wallet itself has used is not left out automatically. If a real token is left out, open the wallet and press "Not fake" in step 4.
Blockchain check: amounts are added exactly, and the closing balance of the network coin is compared with the live balance from the last check. A red message shows any difference.
Prices of unknown tokens: a token is only priced automatically when its contract is on the software's list. Anything else shows "No price", because another coin may use the same name. To allow it, open Pricing and map the full contract address, for example 0xcontract-address=TOKEN, after checking that it is the coin listed on Binance.
Labels: choose one in the LABEL column, or tick several transactions, choose a label and press Apply label. Coins in: Buy, Airdrop, Income, Interest, Staking reward, Mining, Transfer in. Coins out: Sell, Payment, Transfer out. A label never changes the direction or quantity.
Calculate gain / loss: only transactions labelled Sell or Payment count, and a cost is only known when the purchase is labelled Buy (or income) and has a price. Sales that cannot be calculated are listed with the reason and are not in the total. Gas paid in coins uses those coins up, so it lowers the result by what they cost; gas without a sale is shown under fees. Same method and figures as Crypto Tax. An estimate, not tax advice.

WALLET SYNC (sidebar > Wallet Sync)
Step 1 - Sync a wallet
1. Copy the wallet address from Etherscan (or copy the whole address page link; the network is detected from the link, e.g. basescan.org selects Base).
2. Paste it, choose the network if needed, paste your Etherscan API key and press Sync wallet.
3. The app reads every dataset a subledger needs from the explorer: normal transactions (gas fee, method, nonce, block), internal contract transfers, ERC-20 transfers (contract, token name, exact decimals), ERC-721 and ERC-1155 NFTs (token ID), and on Ethereum staking withdrawals and mined blocks.
4. Failed transactions are booked as gas only (no funds moved). Zero-value token transfers (address poisoning) are ignored. History beyond Etherscan's 10,000-row limit is read in block windows. Nothing is saved until every page has loaded, so a failed request never leaves a partial sync. Re-syncing never creates duplicates.
5. A wallet profile is created for the address, and balances are checked automatically after the sync.

Step 2 - Compare balances
Shows, for the network coin and every token, the balance in the software, the live on-chain balance, and the difference (on-chain minus software). Suspected fake tokens are not checked.

Step 3 - Fix differences
Find causes re-reads the full history and compares it with the software record by record:
- Duplicate records (for example an Etherscan CSV import plus an API sync): extra copies are removed.
- Failed transactions booked as transfers: removed, and the gas fee is booked instead.
- Quantity, fee or direction edited away from the chain: on-chain values are restored.
- Missing on-chain records: added for review.
- Synced records the chain no longer returns: removed.
- Manual or CSV records with no on-chain match: listed for you to tick and remove; never removed automatically.
Fix all applies every fix except the manual-record one. When every record matches but a balance still differs (rebasing tokens such as stETH, L1 data fees on Base/Optimism, pending transactions), you can post a balance adjustment with a reason. Every change reverses posted journal entries for audit.

Step 4 - Remove fake tokens
Tokens are flagged with the reasons shown: a website or bait words in the name, look-alike characters, using a major token's symbol (USDT, USDC, WETH...) from a contract that is not the official one, zero-value transfers, or only ever received with no market price. "Likely fake" tokens are pre-selected. Removed tokens are hidden from later syncs and balance checks and can be restored; "Not fake" stops a token being flagged again. Likely-fake tokens are also skipped by automatic pricing.

Etherscan API V2 is used for Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB Smart Chain and Avalanche C-Chain. A free key covers Ethereum, Arbitrum and Polygon; some networks need a paid Etherscan plan, and the app says so when that is the case. The key is kept in memory only while the Wallet Sync page is open and is never saved.
Bitcoin sync uses public address history from mempool.space and stops at 1,000 transactions. Solana sync paginates confirmed signatures returned by the public mainnet RPC; older history may be unavailable. Both are under "Bitcoin and Solana" on the Wallet Sync page.
Use public addresses only. No wallet signing or private-key operations are performed.

TRANSACTION FILTERS
In Transactions, use Wallet address to filter records by the saved wallet, sender, or recipient address. Full or partial, case-insensitive matches combine with the other filters.

WALLET BALANCE CHECK
1. In Wallets, add a profile with a wallet name, network, and public address. The token ticker is optional and defaults to the network's native coin.
2. To check a specific ERC-20 or Solana token balance, add its contract or mint and ticker. For EVM tokens, enter the contract's decimals; native-token profiles do not use this value. This balance-check profile is separate from wallet sync, which imports all available EVM token activity without requiring a ticker.
3. Check software balance to recalculate the balance from matching imported activity saved in this browser.
4. Check API to read one public-network balance, or select Refresh all on Overview to check every saved wallet profile in one batch. The latest successful balance and check time are saved with the wallet profile and shown on Overview. EVM checks request a newly rotated Etherscan API key; for a batch, enter it once. The key is used only for the requests and is never saved. Bitcoin and Solana checks use public APIs without a key.
5. Compare the results, keeping in mind that incomplete imported history can make the software balance differ from the live balance.
Overview shows the balance difference as on-chain minus software. Variance is the signed difference divided by the absolute software balance; it is unavailable when there is no matching imported activity or the software balance is zero.
Wallet profiles and their latest balance snapshots are saved in the local workspace backup. API keys are never saved. Never enter private keys or seed phrases.
Deleting a wallet offers three choices: delete the profile only, delete the profile and its transactions for that address/network, or cancel. Posted ledger entries for deleted transactions are reversed for audit.

HISTORICAL PRICES
1. Missing transaction prices are fetched automatically after a successful CSV import or wallet sync. Open Pricing to retry missing prices or refresh current holding values.
2. Historical prices use Binance public Spot API daily candles; live prices use Binance public ticker data. No Binance API key is requested or stored.
3. Configure exact-asset-ticker=BINANCE_SYMBOL mappings in Pricing when an asset ticker differs from Binance's base-asset symbol. Verify ERC-20 contracts before mapping; Unicode lookalike tickers are never assumed to represent the similarly named asset. SPL mint IDs can be mapped after identifying the token.
4. USD prices use USDT/USDC markets and treat those stablecoins as USD. Other reporting currencies use a direct pair or convert through available USDT spot markets; the app does not label USDT as another fiat currency.
5. Unsupported pairs, missing historical candles, or network/API failures are shown in the import or Pricing status. Imports remain saved if automatic pricing is unavailable. Verify every fetched price before accounting or tax use.

REPORTS
Open Reports, choose a report, and filter it by wallet, coin and period. Every report can be printed or exported as CSV; the CSV always has all rows, the page and a print show 200 at a time.
- Inventory Report: coins on hand at a date, their cost with the chosen method, market value, unrealized gain or loss, and the lots that are left. There is no gain or loss when the cost is not fully known.
- Balance Check Report: balances in this software against those last read from the blockchain, differences first. To read them again, open the wallet.
- Balance Report: opening balance, in, out, fees and closing balance of every coin in every wallet.
- All Transaction Report: every saved transaction. Fake tokens are listed and marked, but not counted.
- Register: every movement, oldest first, with the balance after it, like a bank statement. Coin fees have their own line.
- Ledger summary: the trial balance, income, fees and realized result.

US TAX WORKPAPER
1. In Settings, set Tax jurisdiction to US, USA, or United States, and set reporting currency to USD.
2. Open Crypto Tax and select the tax year.
3. Review the selected-cost-basis capital-disposition estimate and recorded Reward income candidates. Export the CSV workpaper for review.
4. Confirm every classification, acquisition date, USD value, fee, and basis with your records and a tax professional.

The workpaper estimates short- and long-term results from the transaction history and treats recorded Reward entries as ordinary-income candidates. It is not Form 8949, Schedule D, or a filed tax return. Lots use recorded account IDs; basis continuity is estimated only for matched same-hash wallet transfers with matching asset/event and near-equal quantity, with transfer lot allocation following acquisition order. Exact-lot identification, unmatched transfer basis allocation, 1099-DA reconciliation, crypto-paid fee dispositions, and tax owed are not implemented. Do not file the CSV as-is.

SECURITY
- Only enter public wallet addresses and API keys for the named data providers.
- Never enter a wallet seed phrase, private key or exchange password.
- Etherscan API keys are never saved by this app. They are cleared from their form after use, but remain visible to the browser while the page is open; use this local prototype only on a trusted PC. Binance market pricing uses public endpoints and needs no API key.
- Do not publish your API key or commit it to GitHub.

DATA / ACCOUNTING LIMITATIONS
- The workspace is stored in this browser's database (IndexedDB), on this computer only. It holds far more than the 5 MB of the earlier versions; a wallet with 18,000 records needs about 23 MB. Data of an earlier version is moved automatically the first time a page opens. Clearing the browser's site data deletes it, so download a backup regularly.
- Only one tab can save at a time: a tab with older data asks you to reload instead of overwriting newer changes.
- Transactions are shown 200 at a time. Totals, filters, "Select all found" and exports always use all of them. Other long lists show their first 200 rows.
- Imports are deduplicated by transaction/source identifiers where available.
- Imported transaction values may be missing or denominated in a quote currency other than the reporting currency. Binance pricing runs automatically for missing prices after import/sync; review every imported and fetched value before financial or tax use.
- EVM sync imports native, internal, ERC-20, NFT, staking-withdrawal and mined-block activity; NFTs are recorded but not valued or balance-checked. Bitcoin sync summarizes address-level net movements. Solana sync checks recent native and SPL balance changes; token symbols, swaps, NFTs, DeFi activity, bridge matching, and full semantic decoding are not implemented.
- Exchange CSV layouts vary by export. Imported trade/conversion legs are not automatically paired, and CSV imports do not replace reconciliation against the exchange's official account statement.
- Crypto Tax matches explicitly recorded Sell transactions to Buy, Reward and Deposit lots using the selected method. Deposits have unknown basis unless entered as a Buy or Reward or matched to a qualifying wallet transfer. Same-hash transfers between recorded accounts can carry lots forward; unmatched withdrawals/transfers and crypto-paid fee dispositions need review.
- Use Edit in the Transactions register to correct imported classifications and enter reviewed prices. Only classify a withdrawal as Sell if it was actually a disposal; self-transfers should remain transfers/withdrawals.
- Sale proceeds and lot basis require positive prices in the reporting currency. Manual fiat fees use the reporting currency; crypto-denominated fees are recorded in their asset units. A sale's coin fee is deducted at the cost of the coins used; it is not listed as a separate tax disposition.
- Legacy transactions without currency metadata are assumed to be USD. Changing reporting currency does not convert saved prices or fees.
- Tax results are estimates, not tax advice or a tax filing. The US workpaper is limited as described above; other jurisdictions do not receive jurisdiction-specific calculations. Review transaction classifications, transfer history, valuations and cost basis with a qualified tax professional.
- General Ledger automatically posts balanced entries for valued buys, complete-basis sells, rewards and valued crypto-fee transactions. It preserves reversals and shows a trial balance.
- Deposits, withdrawals, transfers, missing-price records, unvalued fees, and sells without complete cost basis stay pending until their account mapping or valuation can be reviewed. Auto-posting does not guess how wallet movements should be classified.
- The journal engine uses the starter chart of accounts and reporting currency. Review mappings and balances with an accountant; this prototype is not certified accounting software.
- Etherscan data can show movements, not necessarily taxable income/disposals; manual review and classification are required.
- Browser CORS/network restrictions may prevent direct API calls in some environments. If that occurs, we can switch the sync request through a small local Python connector without Docker.

BACKUP
Use Import / Export > Download JSON backup regularly. Data does not sync to GitHub or another computer.
