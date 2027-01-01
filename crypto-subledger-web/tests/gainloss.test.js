'use strict';
// Runs the page's own gain / loss calculation (assets/app.js) without the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const WalletSync = require('../assets/walletsync.js');
const TxFlows = require('../assets/txflows.js');

const source = fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8').replace(/\r\n/g, '\n');
const pick = start => {
  const from = source.indexOf(start), end = start.startsWith('function') ? '\n}\n' : '\n';
  assert.ok(from >= 0, start);
  return source.slice(from, source.indexOf(end, from) + end.length);
};
const code = ['function moneyRound(', 'const costBasisMethods', 'const priceTickerOf', 'function transactionCurrency(', 'function transactionPrice(', 'function transactionFee(', 'function cryptoFeeAsset(', 'function transactionFeeValue(', 'function calculateTaxResults('].map(pick).join('\n')
  + '\n' + source.split('\n').find(line => line.startsWith('function borrowedPrice('));
const calculate = (rows, method = 'FIFO', options = {}, coinPrices = {}) => new Function('db', 'WalletSync', 'TxFlows', `${code}\nreturn calculateTaxResults`)({ settings: { currency: 'USD' }, coinPrices }, WalletSync, TxFlows)(rows.map((row, id) => ({ id, fee: 0, accountId: 'ethereum:0x1', source: 'etherscan-ethereum-native', asset: 'ETH', priceCurrency: 'USD', ...row })), method, options);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);
const gas = fee => ({ fee, feeAsset: 'ETH' });
module.exports = { calculate };

test('gas uses up the ETH that paid for it', () => {
  // 10 ETH bought at 100 and all gone at the same price: 1 ETH of gas is the only loss.
  const result = calculate([
    { date: '2026-01-01', type: 'Buy', qty: 10, price: 100 },
    { date: '2026-01-02', type: 'Sell', qty: 4, price: 100, ...gas(0.5) },
    { date: '2026-01-03', type: 'Buy', qty: 5, price: 300 },
    { date: '2026-01-04', type: 'Sell', qty: 5, price: 300, ...gas(0.5) },
    { date: '2026-01-05', type: 'Sell', qty: 5, price: 300 }
  ]);
  assert.equal(result.completeCount, 3);
  near(result.sales[0].fee, 50);
  near(result.sales[1].fee, 50);
  near(result.totalGain, -50 + (1500 - 500 - 50) + 0);
});

test('every method accounts for the full cost when everything is sold', () => {
  for (const method of ['FIFO', 'LIFO', 'Average Cost']) {
    const result = calculate([
      { date: '2026-01-01', type: 'Buy', qty: 2, price: 100 },
      { date: '2026-01-02', type: 'Buy', qty: 2, price: 200 },
      { date: '2026-01-03', type: 'Sell', qty: 1.9, price: 150, ...gas(0.1) },
      { date: '2026-01-04', type: 'Sell', qty: 1.9, price: 150, ...gas(0.1) }
    ], method);
    near(result.totalGain, 3.8 * 150 - 600);
  }
});

test('gas of transfers and failed transactions is not a loss on sales; only its price change is a gain', () => {
  const result = calculate([
    { date: '2026-01-01', type: 'Buy', qty: 1, price: 100 },
    { date: '2026-01-02', type: 'Buy', qty: 1, price: 500 },
    { date: '2026-01-03', type: 'Fee', qty: 0.5, price: 100, ...gas(0.5) },
    { date: '2026-01-04', type: 'Withdrawal', asset: 'USDC', qty: 1, price: 1, ...gas(0.5) },
    { date: '2026-01-05', type: 'Sell', qty: 1, price: 500 }
  ]);
  near(result.totalGain, 0);
  // The fee of 0.5 ETH was worth what it cost. The ETH paid for the USDC transfer has no price, so it stays open.
  near(result.gasGain, 0);
  assert.equal(result.gas.length, 2);
  assert.equal(result.gasOpen, 1);
});

/* ---------- Gas in the general ledger ---------- */
const ledgerCode = ['function journalAmount(', 'function accountName(', 'function activeJournalEntry(', 'const journalIndex', 'function journalOf(', 'function journalLine(', 'function saveJournalEntry(', 'function reverseJournalEntries(', 'function usesCoinCost(', 'function gasLines(', 'function postTransaction(', 'function postPendingTransactions(', 'function rebuildPostedSales('].map(name => name === 'function usesCoinCost(' ? source.split('\n').find(line => line.startsWith(name)) : pick(name)).join('\n');
function ledger(rows, coinPrices = {}) {
  let next = 0;
  const db = { settings: { currency: 'USD', method: 'FIFO' }, coinPrices, accounts: [], journalEntries: [], transactions: rows.map((row, id) => ({ id, fee: 0, accountId: 'ethereum:0x1', source: 'etherscan-ethereum-native', asset: 'ETH', priceCurrency: 'USD', ...row })) };
  const api = new Function('db', 'WalletSync', 'TxFlows', 'newRecordId', 'refreshFakes', `${code}\n${ledgerCode}\nreturn {calculateTaxResults,postPendingTransactions,rebuildPostedSales,reverseJournalEntries}`)(db, WalletSync, TxFlows, () => ++next, () => {});
  const balance = account => db.journalEntries.flatMap(entry => entry.lines).filter(line => line.accountCode === account).reduce((sum, line) => sum + Math.round(line.debit * 100) - Math.round(line.credit * 100), 0) / 100;
  for (const entry of db.journalEntries) assert.ok(entry);
  return { db, api, balance, post: () => api.postPendingTransactions(db.transactions) };
}
const fee = (date, qty, price) => ({ date, type: 'Fee', qty, price, ...gas(qty) });

test('a gas fee is booked at its value, and its coins leave at their cost', () => {
  const book = ledger([{ date: '2026-01-01', type: 'Buy', qty: 1, price: 1000 }, fee('2026-01-02', 0.1, 1500)]);
  book.post();
  near(book.balance('5000'), 150);
  near(book.balance('1100'), 900);
  near(book.balance('4000'), -50);
  near(book.api.calculateTaxResults(book.db.transactions, 'FIFO').realizedGain, 50);
  book.post();
  assert.equal(book.db.journalEntries.length, 2);
});

test('gas that lost value books a loss, also for a fee on a transfer', () => {
  const book = ledger([{ date: '2026-01-01', type: 'Buy', qty: 1, price: 1000 }, { date: '2026-01-02', type: 'Withdrawal', qty: 0.5, price: 800, ...gas(0.1) }]);
  book.post();
  near(book.balance('5000'), 80);
  near(book.balance('5100'), 20);
  near(book.balance('1100'), 900);
  const sent = book.db.transactions[1];
  assert.match(sent.accountingStatus, /^Gas posted/);
  book.post();
  assert.equal(book.db.journalEntries.length, 2);
  // Labelling the transfer as a sale replaces the gas entry with a full one.
  book.api.reverseJournalEntries(sent, 'Label changed');
  sent.type = 'Sell';
  book.post();
  assert.match(sent.accountingStatus, /^Posted/);
  near(book.balance('5000'), 80);
  near(book.balance('1100'), 400);
  near(book.balance('1000'), -1000 + 400);
});

test('many tiny fees add up to the exact cent in the ledger', () => {
  const rows = [{ date: '2026-01-01', type: 'Buy', qty: 1, price: 1000 }];
  for (let index = 0; index < 1000; index++) rows.push(fee('2026-01-02', 0.000002, 1100));
  const book = ledger(rows);
  book.post();
  near(book.balance('5000'), 2.2);
  near(book.balance('1100'), 998);
  near(book.balance('4000') + book.balance('5100'), -0.2);
  assert.equal(book.balance('5100'), 0);
});

test('gas waits until the cost of its coins is known', () => {
  const book = ledger([{ date: '2026-01-01', type: 'Deposit', qty: 1, price: 1000 }, fee('2026-01-02', 0.1, 1500)]);
  book.post();
  assert.equal(book.db.journalEntries.length, 0);
  assert.equal(book.db.transactions[1].accountingStatus, 'Pending: cost of these coins is not known');
  book.db.transactions[0].type = 'Buy';
  book.post();
  near(book.balance('5000'), 150);
});

test('a purchase and a sale with gas in coins can be booked and match the calculated gain', () => {
  const book = ledger([
    { date: '2026-01-01', type: 'Buy', qty: 1, price: 1000 },
    { date: '2026-01-02', type: 'Buy', asset: 'USDC', qty: 100, price: 1, ...gas(0.01) },
    { date: '2026-01-03', type: 'Sell', asset: 'USDC', qty: 100, price: 3, ...gas(0.01) }
  ], { 'ETH|2026-01-02|USD': 2000, 'ETH|2026-01-03|USD': 3000 });
  book.post();
  assert.ok(book.db.transactions.every(tx => tx.accountingStatus.startsWith('Posted')));
  const result = book.api.calculateTaxResults(book.db.transactions, 'FIFO');
  near(-(book.balance('4000') + book.balance('5100') + book.balance('5000')), result.realizedGain);
  near(book.balance('1100'), 980);
});

test('changing the cost method books sales and gas again', () => {
  const book = ledger([{ date: '2026-01-01', type: 'Buy', qty: 1, price: 1000 }, { date: '2026-01-02', type: 'Buy', qty: 1, price: 2000 }, fee('2026-01-03', 0.1, 2000)]);
  book.post();
  near(book.balance('1100'), 2900);
  book.db.settings.method = 'LIFO';
  book.api.rebuildPostedSales();
  near(book.balance('1100'), 2800);
  near(book.balance('5000'), 200);
  near(book.balance('4000'), 0);
});

test('gas on a purchase is added to its cost', () => {
  const result = calculate([
    { date: '2026-01-01', type: 'Buy', qty: 1, price: 100 },
    { date: '2026-01-02', type: 'Buy', asset: 'USDC', qty: 10, price: 1, ...gas(0.1) },
    { date: '2026-01-03', type: 'Sell', asset: 'USDC', qty: 10, price: 3 }
  ]);
  near(result.totalGain, 30 - 20);
});

test('gas with an unknown cost counts at its price that day, and stays open without one', () => {
  const rows = [
    { date: '2026-01-01', type: 'Deposit', qty: 1 },
    { date: '2026-01-02', type: 'Buy', asset: 'USDC', qty: 10, price: 1 },
    { date: '2026-01-03', type: 'Sell', asset: 'USDC', qty: 10, price: 3, ...gas(0.01) }
  ];
  near(calculate(rows, 'FIFO', {}, { 'ETH|2026-01-03|USD': 200 }).totalGain, 18);
  assert.equal(calculate(rows).completeCount, 0);
});

test('a Binance price saved earlier for a token with an unknown contract is ignored', () => {
  const result = calculate([
    { date: '2026-01-01', type: 'Reward', asset: 'HYPER', tokenContract: '0x98d14a593f7bd1969e16def83c546ad77c3162ad', chainId: 1, qty: 5, price: 0.0377, priceSource: 'Binance historical daily close (HYPERUSDT, UTC)' },
    { date: '2026-01-02', type: 'Sell', asset: 'HYPER', tokenContract: '0x98d14a593f7bd1969e16def83c546ad77c3162ad', chainId: 1, qty: 5, price: 2, priceSource: 'Edited' }
  ]);
  assert.equal(result.completeCount, 0);
});
