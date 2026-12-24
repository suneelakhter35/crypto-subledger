'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const flows = require('../assets/txflows.js');
const { calculate } = require('./gainloss.test.js');

const rows = [
  { date: '2026-03-01', time: '2026-03-01T12:00:00Z', asset: 'ETH', type: 'Withdrawal', qty: 1 },
  { date: '2026-03-01', time: '2026-03-01T08:00:00Z', asset: 'ETH', type: 'Deposit', qty: 0.3 },
  { date: '2026-01-01', asset: 'ETH', type: 'Buy', qty: 2 },
  { date: '2026-02-01', asset: 'USDC', type: 'Withdrawal', qty: 5, fee: 0.1, feeAsset: 'ETH', source: 'etherscan-1-api' },
  { date: '2026-01-15', asset: 'USDC', type: 'Deposit', qty: 7 },
  { date: '2026-02-02', asset: 'ETH', type: 'Transfer', qty: 9 },
  { date: '2026-02-03', asset: 'ETH', type: 'Deposit', qty: 50, spam: true }
];
const view = lines => lines.map(line => [line.asset, line.kind, line.in, line.out, line.balance]);

test('the register runs oldest first with the balance of each coin', () => {
  const result = flows.register(rows);
  assert.deepEqual(view(result.lines), [
    ['ETH', 'movement', '2', '', '2'],
    ['USDC', 'movement', '7', '', '7'],
    ['USDC', 'movement', '', '5', '2'],
    ['ETH', 'fee', '', '0.1', '1.9'],
    ['ETH', 'movement', '0.3', '', '2.2'],
    ['ETH', 'movement', '', '1', '1.2']
  ]);
  assert.equal(result.skipped, 1);
});

test('a register period starts with the opening balance', () => {
  const result = flows.register(rows, { from: '2026-02-01', to: '2026-02-28', asset: 'ETH' });
  assert.deepEqual(result.opening.map(item => item.exact), ['2']);
  assert.deepEqual(view(result.lines), [['ETH', 'fee', '', '0.1', '1.9']]);
  assert.equal(result.closing[0].exact, '1.9');
});

test('register and balance report close with the same balances', () => {
  const none = () => null;
  for (const period of [{}, { from: '2026-02-01' }, { to: '2026-02-01' }]) {
    const closing = Object.fromEntries(flows.register(rows, period).closing.map(item => [item.id, item.exact]));
    for (const coin of flows.summarize(rows, { ...period, unitPrice: none, feePrice: none, balancePrice: none }).coins) assert.equal(closing[coin.id], coin.exact.closing);
  }
});

test('the lots left over carry their remaining cost', () => {
  const trades = [
    { date: '2026-01-01', type: 'Buy', qty: 2, price: 100 },
    { date: '2026-01-02', type: 'Buy', qty: 1, price: 400 },
    { date: '2026-01-03', type: 'Deposit', qty: 1 },
    { date: '2026-01-04', type: 'Sell', qty: 1.5, price: 500 }
  ];
  const lots = method => calculate(trades, method).lots.map(lot => [lot.date, lot.qty, lot.basis]);
  assert.deepEqual(lots('FIFO'), [['2026-01-01', 0.5, 50], ['2026-01-02', 1, 400], ['2026-01-03', 1, null]]);
  assert.deepEqual(lots('LIFO').map(lot => lot.slice(1)), [[2, 200], [0.5, 200]]);
});

const source = fs.readFileSync(path.join(__dirname, '../assets/reportsui.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = start => { const from = source.indexOf(start); return source.slice(from, source.indexOf('\n}\n', from) + 3); };

test('report periods', () => {
  const period = new Function(`${cut('function reportPeriod(')}return reportPeriod`)();
  assert.deepEqual(period('last-month', '2026-03-31'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(period('last-month', '2026-01-10'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(period('30d', '2026-03-10'), { from: '2026-02-08', to: '2026-03-10' });
  assert.deepEqual(period('last-year', '2026-03-10'), { from: '2025-01-01', to: '2025-12-31' });
  assert.deepEqual(period('all', '2026-03-10'), { from: '', to: '' });
});

test('exported token names cannot run as spreadsheet formulas', async () => {
  let blob;
  const run = new Function('document', 'URL', 'Blob', 'setTimeout', `${cut('function reportCsv(')}return reportCsv`)(
    { createElement: () => ({ click() {} }) }, { createObjectURL: value => { blob = value; return ''; }, revokeObjectURL() {} }, Blob, () => {});
  run('x.csv', ['A'], [['=HYPERLINK("x")', -1.5, 'He said "hi"']]);
  assert.match(await blob.text(), /"'=HYPERLINK\(""x""\)","-1\.5","He said ""hi"""/);
});
