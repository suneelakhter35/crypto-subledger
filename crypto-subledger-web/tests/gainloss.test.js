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
const code = ['const costBasisMethods', 'const priceTickerOf', 'function transactionCurrency(', 'function transactionPrice(', 'function transactionFee(', 'function cryptoFeeAsset(', 'function transactionFeeValue(', 'function calculateTaxResults('].map(pick).join('\n')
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

test('gas of transfers and failed transactions leaves the lots without counting as a loss', () => {
  const result = calculate([
    { date: '2026-01-01', type: 'Buy', qty: 1, price: 100 },
    { date: '2026-01-02', type: 'Buy', qty: 1, price: 500 },
    { date: '2026-01-03', type: 'Fee', qty: 0.5, price: 100, ...gas(0.5) },
    { date: '2026-01-04', type: 'Withdrawal', asset: 'USDC', qty: 1, price: 1, ...gas(0.5) },
    { date: '2026-01-05', type: 'Sell', qty: 1, price: 500 }
  ]);
  near(result.totalGain, 0);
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
