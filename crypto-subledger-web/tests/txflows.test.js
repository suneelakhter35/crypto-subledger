const test = require('node:test');
const assert = require('node:assert/strict');
const flows = require('../assets/txflows.js');
const walletSync = require('../assets/walletsync.js');

const options = extra => ({ unitPrice: tx => tx.price > 0 ? tx.price : null, feePrice: tx => tx.feeUnit ?? null, balancePrice: asset => ({ ETH: { price: 200 }, USDC: { price: 1 } })[asset] || null, ...extra });
const rows = [
  { date: '2026-01-01', asset: 'ETH', type: 'Buy', qty: 2, price: 100 },
  { date: '2026-02-01', asset: 'ETH', type: 'Sell', qty: 0.5, price: 150, fee: 0.1, feeAsset: 'ETH', feeUnit: 150, source: 'etherscan-1-api' },
  { date: '2026-02-02', asset: 'USDC', type: 'Deposit', qty: 75, price: 1 },
  { date: '2026-03-01', asset: 'ETH', type: 'Reward', qty: 1, price: 180 }
];

test('opening, closing and net cash flow of a period', () => {
  const result = flows.summarize(rows, options({ from: '2026-02-01', to: '2026-02-28' }));
  assert.equal(result.opening.total, 400);
  assert.equal(result.received, 75);
  assert.equal(result.spent, 75);
  assert.equal(result.fees, 15);
  assert.equal(result.net, -15);
  assert.equal(result.closing.total, 1.4 * 200 + 75);
  assert.equal(result.count, 2);
});
test('without a start date the opening balance is zero, and coins roll forward', () => {
  const result = flows.summarize(rows, options());
  assert.equal(result.opening.total, 0);
  for (const coin of result.coins) assert.ok(Math.abs(coin.opening + coin.in - coin.out - coin.fee - coin.closing) < 1e-12);
  const jan = flows.summarize(rows, options({ to: '2026-01-31' })), feb = flows.summarize(rows, options({ from: '2026-02-01' }));
  assert.equal(jan.closing.total, feb.opening.total);
});
test('missing prices are counted, never treated as zero; fakes and NFTs are left out', () => {
  const result = flows.summarize([...rows, { date: '2026-02-03', asset: 'XYZ', type: 'Deposit', qty: 5, price: 0 }, { date: '2026-02-03', asset: 'ETH', type: 'Deposit', qty: 99, price: 1, spam: true }, { date: '2026-02-03', asset: 'APE', type: 'Deposit', qty: 1, nft: true }], options());
  assert.equal(result.unpriced, 1);
  assert.deepEqual(result.closing.missing, ['XYZ']);
  assert.equal(result.coins.length, 3);
});
test('one coin can be chosen, including fees paid in it', () => {
  const result = flows.summarize([{ date: '2026-01-01', asset: 'USDC', type: 'Withdrawal', qty: 5, price: 1, fee: 0.01, feeAsset: 'ETH', source: 'file-other' }], options({ asset: 'ETH' }));
  assert.equal(result.coins.length, 1);
  assert.equal(result.coins[0].closing, -0.01);
});
test('Bitcoin rows are already net of the fee', () => {
  assert.equal(flows.separateFee({ type: 'Withdrawal', fee: 0.1, feeAsset: 'BTC', source: 'mempool-bitcoin' }), 0);
});
test('labels keep the direction of a movement', () => {
  const incoming = { type: 'Deposit' }, outgoing = { type: 'Withdrawal' };
  assert.equal(flows.labelChange(incoming, 'sell'), null);
  assert.equal(flows.labelChange(outgoing, 'buy'), null);
  assert.equal(flows.labelChange(incoming, 'staking').type, 'Reward');
  assert.equal(flows.labelChange(outgoing, 'payment').type, 'Sell');
  assert.equal(flows.labelChange(incoming, 'transfer').label, 'transfer-in');
  assert.equal(flows.labelChange(outgoing, 'transfer').label, 'transfer-out');
  assert.equal(flows.labelChange({ type: 'Buy' }, '').type, 'Deposit');
  assert.equal(flows.labelChange({ type: 'Fee' }, 'sell'), null);
  assert.equal(flows.labelChange({ type: 'Transfer', txHash: '0x1' }, 'buy'), null);
  assert.equal(flows.labelChange({ type: 'Transfer' }, 'buy').type, 'Buy');
});
test('a saved label is ignored once the type was edited to something else', () => {
  assert.equal(flows.labelOf({ type: 'Reward', label: 'airdrop' }).id, 'airdrop');
  assert.equal(flows.labelOf({ type: 'Buy', label: 'airdrop' }).id, 'buy');
  assert.equal(flows.needsLabel({ type: 'Deposit' }), true);
  assert.equal(flows.needsLabel({ type: 'Deposit', label: 'transfer-in' }), false);
});
test('a labelled record is still recognised by a later sync or import', () => {
  const base = { txHash: '0xAB', asset: 'ETH', qty: 1 };
  assert.equal(walletSync.movementKey({ ...base, type: 'Buy' }), walletSync.movementKey({ ...base, type: 'Deposit' }));
  assert.equal(walletSync.movementKey({ ...base, type: 'Sell' }), walletSync.movementKey({ ...base, type: 'Withdrawal' }));
  assert.notEqual(walletSync.movementKey({ ...base, type: 'Fee' }), walletSync.movementKey({ ...base, type: 'Withdrawal' }));
});
