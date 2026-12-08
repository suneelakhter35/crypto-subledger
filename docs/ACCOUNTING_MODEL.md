# Accounting Model

## Core invariants
- Every posted journal entry balances debits and credits per functional currency.
- Journal lines are immutable after posting.
- Corrections are represented by reversal and replacement entries.
- Each entry links to source events and valuation evidence.
- Asset quantity movements and functional-currency valuation are both traceable.
- Rounding rules are explicit and policy-controlled.

## Suggested account classes
| Class | Examples |
|---|---|
| Assets | Exchange cash, crypto inventory, receivables |
| Liabilities | Customer payable, tax payable |
| Equity | Owner contributions, retained earnings |
| Income | Trading gains, staking rewards, fee income |
| Expenses | Network fees, exchange fees, operating expenses |

## Illustrative acquisition
A purchase of crypto for 100 USD, excluding fees:

- Debit crypto asset inventory: 100 USD
- Credit cash: 100 USD

The crypto quantity is recorded in the asset subledger with its acquisition lot and source reference.

## Illustrative disposal
For proceeds of 140 USD and carrying cost of 100 USD:

- Debit cash: 140 USD
- Credit crypto asset inventory: 100 USD
- Credit realized gain: 40 USD

Tax treatment is computed separately using the applicable jurisdiction policy and tax-lot method. Book carrying value and tax basis may differ.

## Precision
Use Python Decimal and database NUMERIC columns. Never convert financial values through binary floating point. Store asset quantities at sufficient precision and apply currency-specific rounding only at defined posting/reporting boundaries.
