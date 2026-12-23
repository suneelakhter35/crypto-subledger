'use strict';
// Dates must not depend on the computer's own time zone.
process.env.TZ = 'Asia/Karachi';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../assets/fileimport.js');

function read(text, template = 'other', options = {}) {
  const table = F.parseTable(text), mapping = F.guessMapping(table);
  const order = F.detectDateOrder(table, mapping);
  return { table, mapping, order, ...F.mapRows(table, mapping, { template, dateOrder: order === 'dmy' ? 'dmy' : 'mdy', ...options }) };
}
const brief = tx => [tx.date, tx.type, tx.asset, tx.qty];

test('the downloadable template is understood and its example rows are never imported', () => {
  const result = read(F.templateCsv(), 'standard');
  assert.equal(result.records.length, 0);
  assert.equal(result.skipped.length, 2);
  for (const id of ['date', 'asset', 'type', 'qty', 'price', 'priceCurrency', 'fee', 'feeAsset', 'from', 'to', 'hash', 'status', 'note']) assert.ok(result.mapping[id] >= 0, id);
});

test('dates are UTC whatever the time zone of the computer', () => {
  assert.equal(F.parseDate('2026-01-02 00:30:00').date, '2026-01-02');
  assert.equal(F.parseDate('2026-01-02T00:30:00Z').date, '2026-01-02');
  assert.equal(F.parseDate('2026-01-02 00:30:00+05:00').date, '2026-01-01');
  assert.equal(F.parseDate('26-01-02 00:30:00').date, '2026-01-02');
  assert.equal(F.parseDate('1767225600').date, '2026-01-01');
  assert.equal(F.parseDate('Jan 5, 2026 1:00 AM').date, '2026-01-05');
  assert.equal(F.parseDate('31/12/2025 23:59', 'dmy').date, '2025-12-31');
  assert.equal(F.parseDate('02/30/2026'), null);
  assert.equal(F.parseDate('hello'), null);
});

test('day/month order is detected, or reported as ambiguous', () => {
  const order = dates => { const t = F.parseTable('Date,Coin,Amount\n' + dates.map(d => `${d},BTC,1`).join('\n')); return F.detectDateOrder(t, F.guessMapping(t)); };
  assert.equal(order(['25/12/2025', '01/02/2026']), 'dmy');
  assert.equal(order(['12/25/2025']), 'mdy');
  assert.equal(order(['01/02/2026']), 'ambiguous');
  assert.equal(order(['2026-02-01']), 'none');
});

test('Coinbase export with a preamble and signed quantities', () => {
  const result = read(['', 'Transactions', 'User,Someone,abc',
    'ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes',
    'a1,2026-01-05 10:00:00 UTC,Buy,BTC,0.01,USD,"$40,000.00",$400.00,$404.00,$4.00,Bought 0.01 BTC',
    'a2,2026-01-06 10:00:00 UTC,Send,BTC,-0.004,USD,$41000,$164,$164,$0.00,Sent',
    'a3,2026-01-07 10:00:00 UTC,Staking Income,ETH,0.001,USD,$2000,$2,$2,$0.00,',
    'a4,2026-01-08 10:00:00 UTC,Convert,ETH,-0.5,USD,$2000,$1000,$1000,$0.00,Converted 0.5 ETH to 1000 USDC',
    'a5,2026-01-09 10:00:00 UTC,Deposit,USD,100,USD,$1,$100,$100,$0.00,'].join('\r\n'), 'coinbase');
  assert.deepEqual(result.records.map(brief), [['2026-01-05', 'Buy', 'BTC', 0.01], ['2026-01-06', 'Withdrawal', 'BTC', 0.004], ['2026-01-07', 'Reward', 'ETH', 0.001], ['2026-01-08', 'Withdrawal', 'ETH', 0.5]]);
  assert.equal(result.records[0].price, 40000);
  assert.equal(result.records[0].fee, 4);
  assert.equal(result.records[0].feeCurrency, 'USD');
  assert.match(result.skipped[0].reason, /Cash/);
});

test('Binance statement: the minus sign decides which way a coin moved', () => {
  const result = read(['User_ID,UTC_Time,Account,Operation,Coin,Change,Remark',
    '1,2026-01-02 00:10:00,Spot,Deposit,USDT,500,', '1,2026-01-02 01:00:00,Spot,Buy,BTC,0.01,', '1,2026-01-02 01:00:00,Spot,Buy,USDT,-400,',
    '1,2026-01-02 01:00:00,Spot,Fee,BNB,-0.001,', '1,2026-01-03 01:00:00,Earn,Simple Earn Flexible Subscription,USDT,-50,', '1,2026-01-04 01:00:00,Earn,Simple Earn Flexible Redemption,USDT,50,'].join('\n'), 'binance');
  assert.deepEqual(result.records.map(tx => tx.type), ['Deposit', 'Buy', 'Withdrawal', 'Fee', 'Withdrawal', 'Deposit']);
  assert.equal(result.records[0].date, '2026-01-02');
});

test('Binance trades: coin and fee suffixes, and the USDT side is booked', () => {
  const result = read(['Date(UTC),Pair,Side,Price,Executed,Amount,Fee',
    '2026-01-02 01:00:00,BTCUSDT,BUY,"40,000",0.01BTC,400USDT,0.4USDT', '2026-01-03 01:00:00,BTCUSDT,SELL,41000,0.01BTC,410USDT,0.0005BNB'].join('\n'), 'binance');
  assert.deepEqual(result.records.map(brief), [['2026-01-02', 'Buy', 'BTC', 0.01], ['2026-01-02', 'Withdrawal', 'USDT', 400.4], ['2026-01-03', 'Sell', 'BTC', 0.01], ['2026-01-03', 'Deposit', 'USDT', 410]]);
  assert.equal(result.records[0].price, 40000);
  assert.equal(result.records[2].feeAsset, 'BNB');
});

test('Kraken ledgers: codes, pending copies, cash legs and staking', () => {
  const result = read(['"txid","refid","time","type","subtype","aclass","asset","amount","fee","balance"',
    '"","R0","2026-01-01 09:00:00","deposit","","currency","XETH","1.0","0",""', '"L0","R0","2026-01-01 09:05:00","deposit","","currency","XETH","1.0","0","1.0"',
    '"L1","R1","2026-01-02 09:00:00","trade","","currency","ZUSD","-400","1","0"', '"L2","R1","2026-01-02 09:00:00","trade","","currency","XXBT","0.01","0.0001","0.0099"',
    '"L3","R2","2026-01-03 09:00:00","transfer","spottostaking","currency","DOT","-5","0","0"', '"L4","R3","2026-01-03 09:00:00","transfer","stakingfromspot","currency","DOT.S","5","0","5"',
    '"L5","R4","2026-01-04 09:00:00","staking","","currency","DOT.S","0.1","0","5.1"'].join('\n'), 'kraken-ledgers');
  assert.deepEqual(result.records.map(brief), [['2026-01-01', 'Deposit', 'ETH', 1], ['2026-01-02', 'Buy', 'BTC', 0.01], ['2026-01-03', 'Withdrawal', 'DOT', 5], ['2026-01-03', 'Deposit', 'DOT', 5], ['2026-01-04', 'Reward', 'DOT', 0.1]]);
  assert.equal(result.records[1].feeAsset, 'BTC');
  assert.equal(result.skipped.length, 2);
});

test('Kraken trades take the coin from the pair and the fee in the quote currency', () => {
  const result = read(['"txid","ordertxid","pair","time","type","ordertype","price","cost","fee","vol","margin","misc","ledgers"',
    '"T1","O1","XXBTZUSD","2026-01-02 09:00:00.1234","buy","limit","40000","400","1","0.01","0","",""', '"T2","O2","XTZUSD","2026-01-03 09:00:00.1","sell","limit","2","20","0.1","10","0","",""'].join('\n'), 'kraken-trades');
  assert.deepEqual(result.records.map(brief), [['2026-01-02', 'Buy', 'BTC', 0.01], ['2026-01-03', 'Sell', 'XTZ', 10]]);
  assert.equal(result.records[0].feeCurrency, 'USD');
});

test('semicolon files with decimal commas', () => {
  const result = read('Date;Coin;Type;Amount\n2026-01-02;ETH;Deposit;1,25\n2026-01-03;ETH;Withdrawal;0,5');
  assert.deepEqual(result.records.map(tx => tx.qty), [1.25, 0.5]);
});

test('failed rows are left out, unknown types are flagged, the wallet coin fills a missing coin', () => {
  const result = read('Date,Type,Amount,Status\n2026-01-02,Deposit,1,Completed\n2026-01-02,Deposit,1,Failed\n2026-01-03,Mystery,2,Completed', 'other', { defaultAsset: 'eth' });
  assert.deepEqual(result.records.map(tx => [tx.asset, tx.type]), [['ETH', 'Deposit'], ['ETH', 'Transfer']]);
  assert.equal(result.unclear, 1);
  assert.equal(result.skipped.length, 1);
});

test('a price in another currency is not used as if it were yours', () => {
  const [record] = read('Date,Coin,Type,Amount,Price,Price Currency\n2026-01-02,BTC,Buy,1,35000,EUR').records;
  assert.equal(record.price, 0);
  assert.match(record.notes, /EUR/);
});

test('importing a longer version of a file only adds the new rows, and real twins are kept', () => {
  const rows = ['2026-01-02 10:00:00,ETH,Deposit,1', '2026-01-02 10:00:00,ETH,Deposit,1', '2026-01-03 10:00:00,ETH,Deposit,2'];
  const first = F.newRecords(read(['Date,Coin,Type,Amount', ...rows].join('\n')).records, [], 'imported:a');
  assert.equal(first.fresh.length, 3);
  const second = F.newRecords(read(['Date,Coin,Type,Amount', '2026-01-01 10:00:00,ETH,Deposit,9', ...rows].join('\n')).records, first.fresh, 'imported:a');
  assert.deepEqual([second.fresh.length, second.already], [1, 3]);
});

test('records booked by the older exchange importer are not booked again', () => {
  const old = [{ date: '2026-01-02', asset: 'BTC', type: 'Buy', qty: 0.01, sourceKey: 'exchange-binance:row:0:x' }];
  const result = F.newRecords(read('UTC_Time,Operation,Coin,Change\n2026-01-02 01:00:00,Buy,BTC,0.01\n2026-01-02 01:00:00,Buy,BTC,0.01').records, old, 'exchange:binance');
  assert.deepEqual([result.fresh.length, result.already], [1, 1]);
});

test('Excel and empty files give a clear message', () => {
  assert.throws(() => F.parseTable('PK\u0003\u0004abc'), /Excel/);
  assert.throws(() => F.parseTable('Date,Coin,Amount\n'), /no transaction rows/);
});
