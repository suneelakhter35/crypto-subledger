'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ws = require('../assets/walletsync.js');

const WALLET = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const FAKE_USDT = '0x9999999999999999999999999999999999999999';
const ETH = n => (BigInt(Math.round(n * 1e6)) * 10n ** 12n).toString();

function history() {
  return {
    txlist: [
      { hash: '0xa1', blockNumber: '100', timeStamp: '1700000000', from: OTHER, to: WALLET, value: ETH(2), gasUsed: '21000', gasPrice: '1000000000', isError: '0' },
      { hash: '0xa2', blockNumber: '101', timeStamp: '1700000100', from: WALLET, to: OTHER, value: ETH(0.5), gasUsed: '21000', gasPrice: '1000000000', isError: '0' },
      // Failed: no value moves, gas is still paid.
      { hash: '0xa3', blockNumber: '102', timeStamp: '1700000200', from: WALLET, to: OTHER, value: ETH(1), gasUsed: '30000', gasPrice: '1000000000', isError: '1' },
      // Token transfer call: zero native value, gas paid.
      { hash: '0xa4', blockNumber: '103', timeStamp: '1700000300', from: WALLET, to: USDC, value: '0', gasUsed: '50000', gasPrice: '1000000000', isError: '0', functionName: 'transfer(address,uint256)' }
    ],
    txlistinternal: [
      { hash: '0xb1', blockNumber: '104', timeStamp: '1700000400', from: OTHER, to: WALLET, value: ETH(0.25), isError: '0', traceId: '0_1' }
    ],
    tokentx: [
      { hash: '0xc1', blockNumber: '99', timeStamp: '1699999000', from: OTHER, to: WALLET, value: '100000000', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '3' },
      { hash: '0xa4', blockNumber: '103', timeStamp: '1700000300', from: WALLET, to: OTHER, value: '40000000', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '7' },
      { hash: '0xd1', blockNumber: '105', timeStamp: '1700000500', from: OTHER, to: WALLET, value: '5000000', tokenDecimal: '6', tokenSymbol: 'USDT', tokenName: 'Visit usdt-claim.com', contractAddress: FAKE_USDT, logIndex: '1' },
      { hash: '0xd2', blockNumber: '106', timeStamp: '1700000600', from: WALLET, to: OTHER, value: '0', tokenDecimal: '6', tokenSymbol: 'USDT', tokenName: 'Tether', contractAddress: FAKE_USDT, logIndex: '2' }
    ],
    tokennfttx: [
      { hash: '0xe1', blockNumber: '107', timeStamp: '1700000700', from: OTHER, to: WALLET, tokenID: '42', tokenSymbol: 'PUNK', tokenName: 'Punk', contractAddress: '0x5555555555555555555555555555555555555555', logIndex: '0' }
    ],
    token1155tx: [],
    txsBeaconWithdrawal: [
      { withdrawalIndex: '9', validatorIndex: '77', address: WALLET, amount: '32000000', blockNumber: '108', timestamp: '1700000800' }
    ],
    getminedblocks: []
  };
}

const normalized = () => ws.normalizeHistory(history(), { address: WALLET, chainId: 1 });

test('parses an address or an explorer link and detects the network', () => {
  assert.deepEqual(ws.parseAddressInput(` ${WALLET} `).address, WALLET);
  const base = ws.parseAddressInput(`https://basescan.org/address/${WALLET}#tokentxns`);
  assert.equal(base.address, WALLET);
  assert.equal(base.network.id, 'base');
  assert.equal(ws.parseAddressInput(`https://etherscan.io/address/${WALLET}`).network.chainId, 1);
  assert.equal(ws.parseAddressInput('not an address').address, '');
});

test('converts base units exactly', () => {
  assert.equal(ws.toDecimalString('1000000000000000001', 18), '1.000000000000000001');
  assert.equal(ws.toDecimalString('100000000', 6), '100');
  assert.equal(ws.toDecimalString('5', 0), '5');
  assert.throws(() => ws.toDecimalString('-1', 18));
});

test('books failed transactions as gas only and skips zero-value token transfers', () => {
  const { records, stats, zeroValueByContract, failedHashes } = normalized();
  const failed = records.filter(record => record.txHash === '0xa3');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].type, 'Fee');
  assert.equal(failed[0].qty, 0.00003);
  assert.deepEqual(failedHashes, ['0xa3']);
  assert.equal(stats.zeroValue, 1);
  assert.equal(zeroValueByContract[FAKE_USDT], 1);
  const gasOnly = records.find(record => record.txHash === '0xa4' && record.type === 'Fee');
  assert.equal(gasOnly.qty, 0.00005);
});

test('pulls internal, NFT and staking withdrawal records with full detail', () => {
  const { records } = normalized();
  const internal = records.find(record => record.eventKind === 'internal');
  assert.equal(internal.type, 'Deposit');
  assert.equal(internal.qty, 0.25);
  const nft = records.find(record => record.eventKind === 'erc721');
  assert.equal(nft.tokenId, '42');
  assert.equal(nft.nft, true);
  const beacon = records.find(record => record.eventKind === 'beacon');
  assert.equal(beacon.qty, 0.032);
  const sent = records.find(record => record.txHash === '0xa2');
  assert.equal(sent.type, 'Withdrawal');
  assert.equal(sent.fee, 0.000021);
  assert.equal(sent.explorerUrl, 'https://etherscan.io/tx/0xa2');
  assert.ok(sent.time.startsWith('2023-11-14T'));
});

test('software balance matches the chain after a clean sync', () => {
  const { records } = normalized();
  const balances = ws.softwareBalances(records, WALLET, 1);
  const expectedEth = 2 - 0.5 - 0.000021 - 0.00003 - 0.00005 + 0.25 + 0.032;
  assert.ok(Math.abs(balances.native.qty - expectedEth) < 1e-12);
  assert.equal(balances[USDC].qty, 60);
  assert.equal(Object.values(balances).some(entry => entry.asset === 'PUNK'), false);
  const rows = ws.compareBalances(balances, { native: { qty: expectedEth }, [USDC]: { qty: 60 } });
  assert.equal(rows.find(row => row.key === 'native').status, 'match');
  assert.equal(rows.find(row => row.key === USDC).status, 'match');
});

test('diagnoses duplicates, failed transfers, edits, missing and manual records', () => {
  const fetched = normalized();
  let id = 1;
  const synced = fetched.records.filter(record => record.txHash !== '0xb1').map(record => ({ ...record, id: id++ }));
  // Old sync booked the failed transaction as a real withdrawal.
  synced.push({ ...fetched.records.find(r => r.txHash === '0xa2'), id: id++, txHash: '0xa3', qty: 1, sourceKey: 'etherscan-ethereum-native:0xa3:0:ETH' });
  // CSV import of the same USDC deposit.
  synced.push({ id: id++, txHash: '0xc1', asset: 'USDC', type: 'Transfer', qty: 100, wallet: WALLET, chainId: 1, network: 'Ethereum mainnet', source: 'etherscan-csv-ethereum', sourceKey: 'etherscan-csv-ethereum:0xc1:row:USDC' });
  // Someone edited a quantity.
  const edited = synced.find(record => record.txHash === '0xa1');
  edited.qty = 3;
  // Manual entry with no chain match.
  synced.push({ id: id++, asset: 'ETH', type: 'Deposit', qty: 1, wallet: WALLET, chainId: 1, network: 'Ethereum mainnet', source: 'manual', sourceKey: 'manual:1' });

  const causes = ws.diagnose(synced, fetched, WALLET, 1);
  const byCode = Object.fromEntries(causes.map(cause => [cause.code, cause]));
  assert.equal(byCode.duplicate.records.length, 1);
  assert.equal(byCode.duplicate.records[0].source, 'etherscan-csv-ethereum');
  assert.equal(byCode.failed.records.length, 1);
  assert.equal(byCode.mismatch.corrections[0].chain.qty, 2);
  assert.equal(byCode.missing.records.length, 1);
  assert.equal(byCode.missing.records[0].txHash, '0xb1');
  assert.equal(byCode.unmatched.records.length, 1);
  assert.equal(byCode.unmatched.optional, true);

  const projected = ws.projectAfterFixes(synced, causes, WALLET, 1);
  const truth = ws.softwareBalances(fetched.records, WALLET, 1);
  // Manual record is optional, so it still counts until the user removes it.
  assert.ok(Math.abs(projected.native.qty - (truth.native.qty + 1)) < 1e-12);
  assert.equal(projected[USDC].qty, truth[USDC].qty);
});

test('flags fake tokens with reasons and leaves the real ones alone', () => {
  const fetched = normalized();
  const candidates = ws.fakeTokenCandidates(fetched.records, WALLET, 1, { zeroValueByContract: fetched.zeroValueByContract });
  assert.equal(candidates.length, 1);
  const fake = candidates[0];
  assert.equal(fake.contract, FAKE_USDT);
  assert.equal(fake.verdict, 'likely');
  assert.ok(fake.reasons.some(reason => reason.includes('official USDT')));
  assert.ok(fake.reasons.some(reason => reason.includes('website')));
  assert.equal(fake.reasons.some(reason => reason.includes('zero-value')), false);
  assert.equal(ws.fakeTokenCandidates(fetched.records, WALLET, 1, { trustedContracts: [FAKE_USDT] }).length, 0);
  const hidden = ws.normalizeHistory(history(), { address: WALLET, chainId: 1, hiddenContracts: [FAKE_USDT] });
  assert.equal(hidden.records.some(record => record.tokenContract === FAKE_USDT), false);
  assert.equal(hidden.stats.hiddenSkipped, 1);
});

test('fetches past the 10,000-row window by sliding the start block', async () => {
  const calls = [];
  const rows = Array.from({ length: 2500 }, (_, index) => ({ hash: `0x${index.toString(16)}`, blockNumber: String(1000 + Math.floor(index / 2)), from: OTHER, to: WALLET, value: '1' }));
  const fetchJson = async url => {
    const params = new URL(url).searchParams;
    calls.push(Object.fromEntries(params));
    const start = Number(params.get('startblock'));
    const page = Number(params.get('page'));
    const result = rows.filter(row => Number(row.blockNumber) >= start).slice((page - 1) * 1000, page * 1000);
    return result.length ? { status: '1', message: 'OK', result } : { status: '0', message: 'No transactions found', result: [] };
  };
  const result = await ws.fetchDataset({ action: 'txlist', label: 'Normal transactions' }, { address: WALLET, chainId: 1, key: 'k', fetchJson, sleep: async () => {} });
  assert.equal(result.length, 2500);
  assert.ok(calls.every(call => Number(call.page) === 1));
  assert.ok(calls.length >= 3);
});

test('keeps identical transfers of one transaction, also where a page ends inside a block', async () => {
  const row = index => ({ hash: `0x${Math.floor(index / 2).toString(16)}`, blockNumber: String(1000 + Math.floor(index / 3)), timeStamp: '1700000000', from: OTHER, to: WALLET, value: '5000000', contractAddress: USDC, tokenSymbol: 'USDC', tokenDecimal: '6' });
  const rows = Array.from({ length: 2600 }, (_, index) => row(index));
  // 1,500 transfers in one block need more than one page of that block.
  for (let index = 0; index < 1500; index++) rows.push({ ...row(index), hash: `0xb${Math.floor(index / 2).toString(16)}`, blockNumber: '5000' });
  const starts = [];
  const fetchJson = async url => {
    const params = new URL(url).searchParams, start = Number(params.get('startblock')), page = Number(params.get('page'));
    starts.push(start);
    const result = rows.filter(item => Number(item.blockNumber) >= start).slice((page - 1) * 1000, page * 1000);
    return { status: '1', message: 'OK', result };
  };
  const context = { address: WALLET, chainId: 1, key: 'k', fetchJson, sleep: async () => {} }, dataset = { action: 'tokentx', label: 'ERC-20 token transfers' };
  const tokentx = await ws.fetchDataset(dataset, context);
  assert.equal(tokentx.length, rows.length);
  const { records } = ws.normalizeHistory({ tokentx }, { address: WALLET, chainId: 1 });
  assert.equal(new Set(records.map(record => record.sourceKey)).size, rows.length);
  assert.equal(ws.softwareBalances(records, WALLET, 1)[USDC].exact, String(rows.length * 5));
  starts.length = 0;
  assert.equal((await ws.fetchDataset(dataset, { ...context, startblock: 5000 })).length, 1500);
  assert.ok(starts.every(start => start === 5000));
});

test('reads the whole history when Etherscan returns pages that are a little short', async () => {
  const rows = Array.from({ length: 2423 }, (_, index) => ({ hash: `0x${index.toString(16)}`, blockNumber: String(1000 + index), from: OTHER, to: WALLET, value: '1' }));
  for (const cap of [1000, 999, 500]) {
    const fetchJson = async url => {
      const params = new URL(url).searchParams, page = Number(params.get('page'));
      return { status: '1', message: 'OK', result: rows.filter(row => Number(row.blockNumber) >= Number(params.get('startblock'))).slice((page - 1) * 1000, (page - 1) * 1000 + cap) };
    };
    const result = await ws.fetchDataset({ action: 'tokentx', label: 'ERC-20 token transfers' }, { address: WALLET, chainId: 1, key: 'k', fetchJson, sleep: async () => {} });
    assert.equal(new Set(result.map(row => row.hash)).size, 2423, `pages of ${cap}`);
    assert.equal(result.length, 2423, `pages of ${cap}`);
  }
});

test('retries rate limits and explains key and plan errors', async () => {
  let attempts = 0;
  const fetchJson = async () => (++attempts < 2 ? { status: '0', message: 'NOTOK', result: 'Max calls per sec rate limit reached (5/sec)' } : { status: '1', message: 'OK', result: [] });
  const rows = await ws.callEtherscan({ action: 'txlist' }, { fetchJson, sleep: async () => {} });
  assert.deepEqual(rows, []);
  assert.equal(attempts, 2);
  await assert.rejects(ws.callEtherscan({}, { fetchJson: async () => ({ status: '0', message: 'NOTOK', result: 'Invalid API Key' }), sleep: async () => {} }), /rejected the API key/);
  await assert.rejects(ws.callEtherscan({}, { network: ws.networkByChain(8453), fetchJson: async () => ({ status: '0', message: 'NOTOK', result: 'Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage.' }), sleep: async () => {} }), /Base needs a paid Etherscan API plan/);
});

test('never flags official tokens, even when poisoners send them zero-value transfers', () => {
  const data = history();
  // Address poisoning: real USDC contract, amount 0, in a transaction the wallet never sent.
  data.tokentx.push({ hash: '0xf1', blockNumber: '110', timeStamp: '1700001000', from: WALLET, to: '0x2222222222222222222222222222222222222299', value: '0', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '1' });
  // Look-alike fake token emitting a spoofed "sent from your wallet" event.
  const LOOKALIKE = '0x2fcad5a5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  data.tokentx.push({ hash: '0xf2', blockNumber: '111', timeStamp: '1700001100', from: WALLET, to: '0x2222222222222222222222222222222222222299', value: '438000000', tokenDecimal: '6', tokenSymbol: 'U\u206fS\u206fD\u03a4', tokenName: 'Tether USD', contractAddress: LOOKALIKE, logIndex: '2' });
  // Plain-ASCII fake that does not imitate anything, only spoofs a send.
  const PLAIN = '0x3854c207bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  data.tokentx.push({ hash: '0xf3', blockNumber: '112', timeStamp: '1700001200', from: WALLET, to: OTHER, value: '1', tokenDecimal: '0', tokenSymbol: 'ERC', tokenName: 'ERC', contractAddress: PLAIN, logIndex: '3' });
  const fetched = ws.normalizeHistory(data, { address: WALLET, chainId: 1 });
  const candidates = ws.fakeTokenCandidates(fetched.records, WALLET, 1, { zeroValueByContract: fetched.zeroValueByContract });
  const contracts = candidates.map(item => item.contract);
  assert.equal(contracts.includes(USDC), false);
  assert.ok(ws.isOfficialContract(1, USDC));
  const lookalike = candidates.find(item => item.contract === LOOKALIKE);
  assert.equal(lookalike.verdict, 'likely');
  assert.ok(lookalike.reasons.some(reason => reason.includes('never signed')));
  assert.ok(lookalike.reasons.some(reason => reason.includes('look-alike')));
  const plain = candidates.find(item => item.contract === PLAIN);
  assert.equal(plain.verdict, 'likely');
  assert.deepEqual(plain.reasons, ['1 fake "sent" transfer in transactions this wallet never signed (address poisoning)']);
  // A real USDC send that the wallet signed (0xa4) is not treated as spoofed.
  assert.equal(candidates.some(item => item.contract === USDC), false);
});

test('lists address-poisoning attempts with the planted look-alike address', () => {
  const data = history();
  const PLANTED = '0x2222222222222222222222222222222222229999';
  data.tokentx.push({ hash: '0xf9', blockNumber: '120', timeStamp: '1700002000', from: WALLET, to: PLANTED, value: '0', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '9' });
  const { poisoning, records } = ws.normalizeHistory(data, { address: WALLET, chainId: 1 });
  const attempt = poisoning.find(item => item.hash === '0xf9');
  assert.equal(attempt.counterparty, PLANTED);
  assert.equal(attempt.direction, 'out');
  assert.equal(attempt.official, true);
  assert.equal(records.some(record => record.txHash === '0xf9'), false);
  assert.ok(ws.isOfficialContract(1, '0x6c3ea9036406852006290770bedfcaba0e23a0e8'));
});

const H = n => '0x' + String(n).repeat(64).slice(0, 64);
const TX_CSV = [
  '"Transaction Hash","Blockno","UnixTimestamp","DateTime (UTC)","From","To","ContractAddress","Value_IN(ETH)","Value_OUT(ETH)","CurrentValue @ $3,100/Eth","TxnFee(ETH)","TxnFee(USD)","Historical $Price/Eth","Status","ErrCode","Method"',
  `"${H(1)}","100","1700000000","2023-11-14 22:13:20","${OTHER}","${WALLET}","","1.5","0","4650","0.00042","1.3","3100","","","Transfer"`,
  `"${H(2)}","101","1700000100","2023-11-14 22:15:00","${WALLET}","${OTHER}","","0","0.25","775","0.000525","1.6","3100","","","Transfer"`,
  `"${H(3)}","102","1700000200","2023-11-14 22:16:40","${WALLET}","${USDC}","","0","0","0","0.0011","3.4","3100","Error(0)","execution reverted","Transfer"`
].join('\n');
const INTERNAL_CSV = [
  '"Txhash","Blockno","UnixTimestamp","DateTime (UTC)","ParentTxFrom","ParentTxTo","ParentTxETH_Value","From","TxTo","ContractAddress","Value_IN(ETH)","Value_OUT(ETH)","CurrentValue @ $3,100/Eth","Historical $Price/Eth","Status","ErrCode","Type"',
  `"${H(4)}","103","1700000300","2023-11-14 22:18:20","${WALLET}","${OTHER}","0","${OTHER}","${WALLET}","","0.1","0","310","3100","0","","call"`
].join('\n');
const TOKEN_CSV = [
  '"Transaction Hash","Blockno","UnixTimestamp","DateTime (UTC)","From","To","TokenValue","USDValueDayOfTx","ContractAddress","TokenName","TokenSymbol"',
  `"${H(5)}","104","1700000400","2023-11-14 22:20:00","${OTHER}","${WALLET}","1,250.5","$1,250.50","${USDC}","USD Coin","USDC"`,
  `"${H(5)}","104","1700000400","2023-11-14 22:20:00","${OTHER}","${WALLET}","2","$2.00","${USDC}","USD Coin","USDC"`,
  `"${H(6)}","105","1700000500","2023-11-14 22:21:40","${WALLET}","${OTHER}","0","$0.00","${USDC}","USD Coin","USDC"`
].join('\n');

test('reads Etherscan CSV exports and books them like an API sync', () => {
  const files = [TX_CSV, INTERNAL_CSV, TOKEN_CSV].map(ws.parseExplorerCsv);
  assert.deepEqual(files.map(file => file.kind), ['txlist', 'txlistinternal', 'tokentx']);
  assert.equal(files[0].nativeSymbol, 'ETH');
  assert.equal(ws.guessCsvWallet(files), WALLET);
  const { records, stats, poisoning } = ws.normalizeHistory(ws.csvDatasets(files), { address: WALLET, chainId: 1 });
  const by = hash => records.filter(record => record.txHash === hash);
  assert.equal(by(H(1))[0].type, 'Deposit');
  assert.equal(by(H(1))[0].qty, 1.5);
  assert.equal(by(H(1))[0].fee, 0, 'the sender pays gas, not the receiver');
  assert.equal(by(H(2))[0].type, 'Withdrawal');
  assert.equal(by(H(2))[0].fee, 0.000525);
  assert.deepEqual(by(H(3)).map(record => [record.type, record.qty]), [['Fee', 0.0011]], 'failed: gas only');
  assert.equal(stats.failed, 1);
  assert.equal(by(H(4))[0].type, 'Deposit');
  assert.equal(by(H(4))[0].qty, 0.1);
  assert.deepEqual(by(H(5)).map(record => record.qty).sort(), [1250.5, 2], 'two transfers in one transaction both kept; thousands comma read');
  assert.equal(poisoning.length, 1);
  assert.equal(stats.zeroValue, 1);
});

test('matches CSV records to API records of the same movement', () => {
  const csv = ws.normalizeHistory(ws.csvDatasets([ws.parseExplorerCsv(TOKEN_CSV)]), { address: WALLET, chainId: 1 }).records;
  const api = ws.normalizeHistory({ tokentx: [
    { hash: H(5), blockNumber: '104', timeStamp: '1700000400', from: OTHER, to: WALLET, value: '1250500000', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '17' },
    { hash: H(5), blockNumber: '104', timeStamp: '1700000400', from: OTHER, to: WALLET, value: '2000000', tokenDecimal: '6', tokenSymbol: 'USDC', tokenName: 'USD Coin', contractAddress: USDC, logIndex: '18' }
  ] }, { address: WALLET, chainId: 1 }).records;
  assert.notDeepEqual(csv.map(r => r.sourceKey).sort(), api.map(r => r.sourceKey).sort());
  assert.deepEqual(csv.map(ws.movementKey).sort(), api.map(ws.movementKey).sort());
});

test('detects BscScan files and rejects files that are not explorer exports', () => {
  const bsc = ws.parseExplorerCsv(TX_CSV.replace(/\(ETH\)/g, '(BNB)'));
  assert.equal(bsc.kind, 'txlist');
  assert.equal(bsc.nativeSymbol, 'BNB');
  assert.equal(ws.parseExplorerCsv('Date,Asset,Amount\n2024-01-01,BTC,1').kind, null);
  assert.equal(ws.unitsToBase('0.000000000000000001', 18), '1');
  assert.equal(ws.unitsToBase('1,000', 18), '1000000000000000000000');
});

test('reads the short Etherscan token export, empty or without a contract column', () => {
  const header = '"Transaction Hash","Blockno","UnixTimestamp","DateTime (UTC)","From","To","Quantity","Method"';
  const empty = ws.parseExplorerCsv(header + '\n');
  assert.equal(empty.kind, 'tokentx');
  assert.equal(empty.total, 0);
  const noContract = ws.parseExplorerCsv(`${header}\n"${H(7)}","1","1700000000","2023-11-14 22:13:20","${OTHER}","${WALLET}","5","Transfer"`);
  assert.equal(noContract.kind, 'tokentx');
  assert.equal(noContract.rows.length, 0);
  assert.equal(noContract.noContract, 1);
});

test('keeps each wallet separate when explorer files of two wallets are mixed', () => {
  const B = '0x3333333333333333333333333333333333333333';
  assert.equal(ws.walletFromFileName('export-token-0x238adA573e2f08aa1f73715E1375c9DB43ADc6A2 (1).csv'), '0x238ada573e2f08aa1f73715e1375c9db43adc6a2');
  assert.equal(ws.walletFromFileName('my-wallet.csv'), '');
  const mine = ws.parseExplorerCsv(TX_CSV);
  const theirs = ws.parseExplorerCsv(TX_CSV.split('\n')[0] + `\n"${H(8)}","110","1700001000","2023-11-14 22:30:00","${OTHER}","${B}","","5","0","0","0","0","0","","","Transfer"` +
    `\n"${H(9)}","111","1700001100","2023-11-14 22:31:40","${B}","${FAKE_USDT}","","0","1","0","0.0001","0","0","","","Transfer"`);
  assert.equal(ws.csvFileWallet({ name: 'export.csv', ...mine }), WALLET);
  assert.equal(ws.csvFileWallet({ name: 'export.csv', ...theirs }), B);
  const { records, stats } = ws.normalizeHistory(ws.csvDatasets([mine, theirs]), { address: WALLET, chainId: 1 });
  assert.equal(records.some(record => record.txHash === H(8)), false, 'a row of another wallet is never booked');
  assert.equal(stats.unrelated, 2);
});
