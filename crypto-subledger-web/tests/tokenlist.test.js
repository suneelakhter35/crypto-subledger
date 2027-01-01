'use strict';
// The token directory: known tokens are recognised on every network, and imitations are not.
const test = require('node:test');
const assert = require('node:assert/strict');
const list = require('../assets/tokenlist.js');
const ws = require('../assets/walletsync.js');
const files = require('../assets/fileimport.js');

const WALLET = '0x1111111111111111111111111111111111111111', OTHER = '0x2222222222222222222222222222222222222222';
const LINK = '0x514910771af9ca656af840dff83e8264ecf986ca', GHO = '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', UNKNOWN = `0x${'ab'.repeat(20)}`, UNKNOWN_MINT = '9'.repeat(44);
const received = (contract, symbol, name, chainId = 1, more = {}) => ws.normalizeHistory({ tokentx: [{ hash: `0x${'a1'.repeat(32)}`, blockNumber: '1', timeStamp: '1700000000', from: OTHER, to: WALLET, value: '1000000000000000000', tokenDecimal: '18', tokenSymbol: symbol, tokenName: name, contractAddress: contract, ...more }] }, { address: WALLET, chainId }).records.map((record, id) => ({ ...record, id }));
const verdict = rows => ws.fakeTokenCandidates(rows, WALLET, rows[0].chainId)[0];

test('the directory covers every network the software reads, and the large coins', () => {
  for (const network of ws.NETWORKS) assert.ok(list.SOURCES[network.chainId], network.name);
  assert.ok(list.count() > 20000);
  for (const symbol of ['BTC', 'ETH', 'SOL', 'XRP', 'ADA', 'DOGE', 'TRX', 'LTC', 'DOT', 'AVAX']) assert.ok(list.coinsNamed(symbol)[0].traded, symbol);
  assert.equal(list.coinsNamed('btc')[0].name, 'Bitcoin');
});

test('one coin has one name and price on every network', () => {
  const bridged = list.search('LINK').tokens.filter(item => item.ticker === 'LINK');
  assert.ok(bridged.length >= 5);
  for (const item of bridged.filter(item => item.chain !== 'solana')) assert.equal(ws.assetId({ asset: 'LINK', tokenContract: item.contract, chainId: Number(item.chain) }), 'LINK');
  assert.equal(ws.assetId({ asset: `SPL:${JUP}` }), 'JUP');
  assert.equal(ws.priceTicker('JUP'), 'JUP');
});

test('a known token that Binance does not trade is recognised but never priced by its name', () => {
  const id = ws.assetId({ asset: 'GHO', tokenContract: GHO, chainId: 1 });
  assert.equal(id, `1:${GHO}`);
  assert.ok(ws.isListedId(id));
  assert.equal(ws.priceTicker(id), '');
  assert.equal(verdict(received(GHO, 'GHO', 'Gho Token')), undefined, 'received only, yet not suspicious');
});

test('Solana tokens keep their exact mint, and an unknown one says so', () => {
  const id = ws.assetId({ asset: `SPL:${UNKNOWN_MINT}` });
  assert.equal(id, `SPL:${UNKNOWN_MINT}`);
  assert.equal(ws.isListedId(id), false);
  assert.match(ws.assetLabel(id), /^Unknown token \(/);
  assert.equal(ws.priceTicker(id), '');
  assert.equal(ws.priceTicker(id, { [id]: 'ABC' }), 'ABC', 'the mapping from Pricing still works');
  assert.notEqual(ws.assetId({ asset: `SPL:${JUP.toLowerCase()}` }), 'JUP', 'another case is another address');
});

test('copies of large coins are fake, on every network', () => {
  for (const [symbol, name] of [['LINK', 'ChainLink Token'], ['SOL', 'Solana'], ['XRP', 'XRP'], ['DOGE', 'Dogecoin'], ['BTC', 'Bitcoin']]) for (const chainId of [1, 8453, 56]) {
    const found = verdict(received(UNKNOWN, symbol, name, chainId));
    assert.ok(found?.excluded, `${symbol} on ${chainId}`);
  }
  assert.match(verdict(received(UNKNOWN, 'SOL', 'x')).reasons[0], /Copies Solana \(SOL\), but this contract is not SOL on Ethereum mainnet/);
  assert.match(verdict(received(UNKNOWN, 'UЅDТ', 'Tether USD')).reasons[0], /imitate USDT/);
});

test('an honest small token is only put up for review, and not left out', () => {
  const found = verdict(received(UNKNOWN, 'HYPER', 'My own project'));
  assert.equal(found.verdict, 'review');
  assert.equal(found.excluded, false);
  assert.ok(found.reasons.some(reason => reason.includes('Has the symbol of Hyperlane')));
});

test('a copied coin never mixes with an exchange record of the real one', () => {
  const id = ws.assetId({ asset: 'SOL', tokenContract: UNKNOWN, chainId: 1 });
  assert.equal(ws.transferName(id), id);
  assert.equal(ws.priceTicker(id), '');
});

test('a file from any explorer is read by contract, not by the name in it', () => {
  const table = files.parseTable(`Date,Token Symbol,Type,Amount,Token Contract Address,Hash\n2026-01-01,LINK,Deposit,1,${LINK},a\n2026-01-02,USDT,Deposit,500,${UNKNOWN},b\n2026-01-03,JUP,Deposit,3,${JUP},c\n2026-01-04,BTC,Deposit,2,,d\n`);
  const rows = files.mapRows(table, files.guessMapping(table)).records;
  assert.deepEqual(rows.map(ws.assetId), ['LINK', `0:${UNKNOWN}`, 'JUP', 'BTC']);
  const fakes = ws.likelyFakeRecords(rows);
  assert.deepEqual(rows.map(row => fakes.has(row)), [false, true, false, false]);
  assert.equal(ws.likelyFakeRecords(rows, [{ chainId: 0, contract: UNKNOWN }]).size, 0, 'the user can say it is real');
});

test('an update adds new tokens, ignores bad rows and cannot change a known one', () => {
  const text = list.additions('1', [{ address: UNKNOWN.toUpperCase().replace('0X', '0x'), symbol: 'NEW;|T' }, { address: LINK, symbol: 'EVIL' }, { address: 'nonsense', symbol: 'X' }, null]);
  assert.equal(text, `${UNKNOWN.slice(2)} NEWT`);
  const before = list.count();
  list.setExtra({ date: '2999-01-01', chains: { 1: `${text};${LINK.slice(2)} EVIL` } });
  assert.equal(list.count(), before + 1);
  assert.deepEqual(list.find(1, UNKNOWN), { symbol: 'NEWT', ticker: '' });
  assert.deepEqual(list.find(1, LINK), { symbol: 'LINK', ticker: 'LINK' });
  list.setExtra(null);
  assert.equal(list.count(), before);
});

test('a bridged token is known by its own contract, or reviewed when no list has it', () => {
  assert.equal(ws.assetId({ asset: 'UNI', tokenContract: '0xbf5140a22578168fd562dccf235e5d43a02ce9b1', chainId: 56 }), 'UNI');
  const bridged = verdict(received(UNKNOWN, 'GNT2', 'Some Bridged Coin', 137));
  assert.equal(bridged.excluded, false);
  // The same symbol and name as a smaller coin: fake only where the real contract is known.
  assert.ok(list.hasSymbol(1, 'GTC'));
  assert.ok(verdict(received(UNKNOWN, 'GTC', 'Gitcoin', 1)).excluded);
});
