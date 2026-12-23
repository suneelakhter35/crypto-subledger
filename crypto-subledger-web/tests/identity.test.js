'use strict';
// Which coin a record belongs to, which records count, and exact totals.
const test = require('node:test');
const assert = require('node:assert/strict');
const ws = require('../assets/walletsync.js');
const flows = require('../assets/txflows.js');

const WALLET = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const ROUTER = '0x3333333333333333333333333333333333333333';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const GENUINE = '0x98d14a593f7bd1969e16def83c546ad77c3162ad';
const contract = n => `0x${String(n).padStart(40, 'f')}`;
const wei = text => { const [whole, part = ''] = text.split('.'); return BigInt(whole + part.padEnd(18, '0')); };
let counter = 0;
const native = (from, to, value, fee = 0n, more = {}) => ({ hash: `0x${(++counter).toString(16).padStart(64, '0')}`, blockNumber: '100', timeStamp: String(1700000000 + counter), from, to, value: String(value), gasUsed: '1', gasPrice: String(fee), isError: '0', ...more });
const token = (from, to, value, address, symbol, more = {}) => ({ hash: `0x${(++counter).toString(16).padStart(64, 'e')}`, blockNumber: '100', timeStamp: String(1700000000 + counter), from, to, value: String(value), tokenDecimal: '18', tokenSymbol: symbol, tokenName: symbol, contractAddress: address, ...more });
const book = datasets => ws.normalizeHistory(datasets, { address: WALLET, chainId: 1 }).records.map((record, id) => ({ ...record, id }));
const summary = (rows, trusted = []) => {
  flows.setFakes(ws.likelyFakeRecords(rows, trusted));
  return flows.summarize(rows, { unitPrice: tx => tx.price || null, feePrice: () => null, balancePrice: () => null });
};
// A total split over many transactions, with the rounding rest in the last one.
const split = (total, count) => Array.from({ length: count }, (_, i) => i < count - 1 ? total / BigInt(count) : total - total / BigInt(count) * BigInt(count - 1));

// Same counts and ETH totals as the wallet of the bug report (at block 26694503). The individual transfers are made
// up, because its address is not known here. The reported fee was rounded to 15 places; this is the exact one.
const INTERNAL = wei('0.018670746415614997'), RECEIVED = wei('13.930048475125645'), SENT = wei('13.904816021142970'), FEES = wei('0.012729033772601770'), CLOSING = '0.01250342021007323';
function reportedWallet() {
  const fees = split(FEES, 546);
  const fakeEth = split(wei('0.13'), 4).map((value, i) => token(WALLET, OTHER, value, contract(i), 'ETH'));
  const spoofed = Array.from({ length: 84 }, (_, i) => token(WALLET, OTHER, 10n ** 18n, contract(100 + i % 7), 'UЅDТ'));
  return {
    txlist: [...split(RECEIVED - INTERNAL, 253).map(value => native(OTHER, WALLET, value)), ...split(SENT, 546).map((value, i) => native(WALLET, OTHER, value, fees[i]))],
    txlistinternal: [{ hash: '0xb1', blockNumber: '100', timeStamp: '1700000400', from: OTHER, to: WALLET, value: String(INTERNAL), isError: '0', traceId: '0' }],
    tokentx: [...fakeEth, ...spoofed, ...Array.from({ length: 13 }, (_, i) => token(OTHER, WALLET, 5n * 10n ** 18n, contract(200 + i), `DROP${i}`))]
  };
}

test('the reported wallet: counts and ETH totals match to the wei', () => {
  const data = reportedWallet(), rows = book(data), result = summary(rows);
  assert.deepEqual([data.txlist.length, data.txlistinternal.length, data.tokentx.length], [799, 1, 101]);
  assert.equal(rows.length, 901);
  assert.equal(result.fake, 88);
  const eth = result.coins.find(item => item.id === 'ETH');
  assert.deepEqual(eth.exact, { opening: '0', in: '13.930048475125645', out: '13.90481602114297', fee: '0.01272903377260177', closing: CLOSING });
  assert.equal(result.coins.length, 14, 'ETH and 13 airdrops');
});

test('every total gives the same ETH balance', () => {
  const rows = book(reportedWallet()), closing = summary(rows).coins.find(item => item.id === 'ETH').exact.closing;
  assert.equal(closing, CLOSING);
  assert.equal(flows.holdings(rows).find(item => item.id === 'ETH').exact, CLOSING);
  assert.equal(ws.softwareBalances(rows, WALLET, 1).native.exact, CLOSING);
});

test('a fake ETH the user marked as real still never joins ETH or takes its price', () => {
  const rows = book(reportedWallet()), result = summary(rows, [{ chainId: 1, contract: contract(0) }]);
  assert.equal(result.fake, 87);
  assert.equal(result.coins.find(item => item.id === 'ETH').exact.closing, CLOSING);
  const fake = result.coins.find(item => item.id === `1:${contract(0)}`);
  assert.equal(fake.asset, 'ETH (0xffff…fff0)');
  assert.equal(fake.exact.closing, '-0.0325');
  assert.equal(ws.priceTicker(fake.id), '');
});

test('coins keep a plain ticker only when they are the network coin or an official contract', () => {
  const id = (asset, tokenContract, chainId = 1) => ws.assetId({ asset, tokenContract, chainId });
  assert.equal(id('eth'), 'ETH');
  assert.equal(id('USDC', USDC.toUpperCase().replace('0X', '0x')), 'USDC');
  assert.equal(id('USDC', contract(1)), `1:${contract(1)}`);
  assert.notEqual(id('HYPER', GENUINE), id('HYPER', GENUINE, 8453));
  assert.equal(ws.priceTicker(id('HYPER', GENUINE)), '', 'an unknown contract is not priced by its name');
  assert.equal(ws.priceTicker(id('HYPER', GENUINE), { [GENUINE.toUpperCase()]: 'HYPER' }), 'HYPER', 'unless the user mapped the contract');
  assert.equal(id('AAVE', '0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9'), 'AAVE');
  assert.equal(ws.transferName(id('HYPER', GENUINE)), 'HYPER');
  assert.equal(ws.transferName(id('USDC', contract(1))), `1:${contract(1)}`);
  assert.equal(ws.priceTicker(id('USDC', contract(1))), '');
  assert.equal(ws.priceTicker(id('BTC', contract(2), 137)), '');
});

test('the live balance check fails on a difference of one wei', () => {
  const software = ws.softwareBalances(book(reportedWallet()), WALLET, 1);
  const check = exact => ws.compareBalances({ native: software.native }, { native: { asset: 'ETH', qty: Number(exact), exact } })[0];
  assert.equal(check(CLOSING).status, 'match');
  const off = check('0.012503420210073231');
  assert.equal(off.status, 'difference');
  assert.equal(off.differenceExact, '0.000000000000000001');
});

test('a swap, a failed transaction and a genuine token trade', () => {
  const swap = native(WALLET, ROUTER, wei('1'), wei('0.002'));
  const sell = native(WALLET, ROUTER, 0n, wei('0.003'));
  const rows = book({
    txlist: [native(OTHER, WALLET, wei('3')), swap, sell, native(WALLET, OTHER, wei('1.5'), wei('0.001'), { isError: '1' })],
    txlistinternal: [{ hash: sell.hash, blockNumber: '101', timeStamp: '1700009000', from: ROUTER, to: WALLET, value: String(wei('0.4')), isError: '0' }],
    tokentx: [token(ROUTER, WALLET, wei('20'), GENUINE, 'HYPER', { hash: swap.hash }), token(WALLET, ROUTER, wei('8'), GENUINE, 'HYPER', { hash: sell.hash })]
  });
  const result = summary(rows), exact = id => result.coins.find(item => item.id === id).exact;
  assert.equal(result.fake, 0);
  assert.equal(exact('ETH').closing, '2.394');
  assert.deepEqual([exact(`1:${GENUINE}`).in, exact(`1:${GENUINE}`).out, exact(`1:${GENUINE}`).closing], ['20', '8', '12']);
});

test('a gasless sale of a real token is not mistaken for a fake transfer', () => {
  // Received, then sold through a relayer: the wallet never signed either transaction.
  const history = sold => book({ txlist: [native(WALLET, OTHER, 1n, 1n)], tokentx: [token(OTHER, WALLET, wei('10'), GENUINE, 'HYPER'), token(WALLET, ROUTER, sold, GENUINE, 'HYPER')] });
  assert.equal(summary(history(wei('10'))).fake, 0);
  assert.equal(summary(history(wei('11'))).fake, 2, 'more was "sent" than the wallet ever had');
});

test('two transfers of one symbol in one transaction are both kept', () => {
  const batch = native(WALLET, ROUTER, 0n, 1n);
  const datasets = { txlist: [batch], tokentx: [1, 2, 2].map(n => token(WALLET, OTHER, n * 1e6, USDC, 'USDC', { hash: batch.hash, tokenDecimal: '6' })) };
  const rows = book(datasets), keys = rows.map(row => row.sourceKey);
  assert.equal(new Set(keys).size, 4);
  assert.ok(keys.includes(`etherscan-ethereum-erc20:${batch.hash}:0:USDC`), 'the first keeps the key of earlier syncs');
  assert.deepEqual(book(datasets).map(row => row.sourceKey), keys);
  assert.equal(summary(rows).coins.find(item => item.id === 'USDC').exact.out, '5');
});

test('sends from a sync are unlabelled withdrawals, never sales', () => {
  const rows = book(reportedWallet()).filter(tx => tx.from === WALLET);
  assert.ok(rows.length > 500);
  assert.ok(rows.every(tx => tx.type === 'Withdrawal' && flows.labelOf(tx) === null));
});

test('an amount changed by hand is used instead of the original chain amount', () => {
  const [record] = book({ txlist: [native(OTHER, WALLET, wei('1.000000000000000001'))] });
  assert.equal(ws.unitsText(ws.qtyUnits(record)), '1.000000000000000001');
  assert.equal(ws.unitsText(ws.qtyUnits({ ...record, qty: 2.5 })), '2.5');
  assert.equal(ws.unitsText(ws.toUnits(1.5e-9) - ws.toUnits('2')), '-1.9999999985');
});
