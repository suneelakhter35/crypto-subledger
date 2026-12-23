// Wallet sync engine for EVM block explorers (Etherscan API V2).
// Pure functions plus a fetch loop that takes an injected fetchJson, so the
// whole engine runs in Node tests without a network or a browser.
(function (root, factory) {
  const walletSync = factory();
  if (typeof module === 'object' && module.exports) module.exports = walletSync;
  else root.WalletSync = walletSync;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const NETWORKS = [
    { id: 'ethereum', name: 'Ethereum mainnet', chainId: 1, nativeAsset: 'ETH', explorer: 'https://etherscan.io', hosts: ['etherscan.io'] },
    { id: 'base', name: 'Base', chainId: 8453, nativeAsset: 'ETH', explorer: 'https://basescan.org', hosts: ['basescan.org'], opStack: true },
    { id: 'arbitrum', name: 'Arbitrum One', chainId: 42161, nativeAsset: 'ETH', explorer: 'https://arbiscan.io', hosts: ['arbiscan.io'] },
    { id: 'optimism', name: 'Optimism', chainId: 10, nativeAsset: 'ETH', explorer: 'https://optimistic.etherscan.io', hosts: ['optimistic.etherscan.io'], opStack: true },
    { id: 'polygon', name: 'Polygon PoS', chainId: 137, nativeAsset: 'POL', explorer: 'https://polygonscan.com', hosts: ['polygonscan.com'] },
    { id: 'bnb', name: 'BNB Smart Chain', chainId: 56, nativeAsset: 'BNB', explorer: 'https://bscscan.com', hosts: ['bscscan.com'] },
    { id: 'avalanche', name: 'Avalanche C-Chain', chainId: 43114, nativeAsset: 'AVAX', explorer: 'https://snowscan.xyz', hosts: ['snowscan.xyz', 'snowtrace.io'] }
  ];

  // Official contracts for widely impersonated tokens. A token that uses one of
  // these symbols on the same chain from any other contract is a strong fake signal.
  const KNOWN_TOKENS = {
    1: {
      USDT: ['0xdac17f958d2ee523a2206206994597c13d831ec7'],
      USDC: ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'],
      DAI: ['0x6b175474e89094c44da98b954eedeac495271d0f'],
      WETH: ['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'],
      WBTC: ['0x2260fac5e5542a773aa44fbcfedf7c193bc2c599'],
      LINK: ['0x514910771af9ca656af840dff83e8264ecf986ca'],
      UNI: ['0x1f9840a85d5af5bf1d1762f925bdaddc4201f984'],
      SHIB: ['0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce'],
      PEPE: ['0x6982508145454ce325ddbe47a25d4ec3d2311933'],
      STETH: ['0xae7ab96520de3a18e5e111b5eaab095312d7fe84'],
      PYUSD: ['0x6c3ea9036406852006290770bedfcaba0e23a0e8'],
      ETH: []
    },
    8453: {
      USDC: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
      USDBC: ['0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca'],
      WETH: ['0x4200000000000000000000000000000000000006'],
      DAI: ['0x50c5725949a6f0c72e6c4a641f24049a917db0cb'],
      ETH: []
    },
    42161: {
      USDC: ['0xaf88d065e77c8cc2239327c5edb3a432268e5831'],
      'USDC.E': ['0xff970a61a04b1ca14834a43f5de4533ebddb5cc8'],
      USDT: ['0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9'],
      WETH: ['0x82af49447d8a07e3bd95bd0d56f35241523fbab1'],
      ARB: ['0x912ce59144191c1204e64559fe8253a0e49e6548'],
      DAI: ['0xda10009cbd5d07dd0cecc66161fc93d7c9000da1'],
      WBTC: ['0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f'],
      ETH: []
    },
    10: {
      USDC: ['0x0b2c639c533813f4aa9d7837caf62653d097ff85'],
      'USDC.E': ['0x7f5c764cbc14f9669b88837ca1490cca17c31607'],
      USDT: ['0x94b008aa00579c1307b0ef2c499ad98a8ce58e58'],
      WETH: ['0x4200000000000000000000000000000000000006'],
      OP: ['0x4200000000000000000000000000000000000042'],
      DAI: ['0xda10009cbd5d07dd0cecc66161fc93d7c9000da1'],
      ETH: []
    },
    137: {
      USDC: ['0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', '0x2791bca1f2de4661ed88a30c99a7a9449aa84174'],
      'USDC.E': ['0x2791bca1f2de4661ed88a30c99a7a9449aa84174'],
      USDT: ['0xc2132d05d31c914a87c6611c10748aeb04b58e8f'],
      WETH: ['0x7ceb23fd6bc0add59e62ac25578270cff1b9f619'],
      DAI: ['0x8f3cf7ad23cd3cadbd9735aff958023239c6a063'],
      WBTC: ['0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6'],
      WPOL: ['0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'],
      WMATIC: ['0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'],
      POL: [],
      MATIC: []
    },
    56: {
      USDT: ['0x55d398326f99059ff775485246999027b3197955'],
      USDC: ['0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'],
      WBNB: ['0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
      ETH: ['0x2170ed0880ac9a755fd29b2688956bd959f933f8'],
      BTCB: ['0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c'],
      BUSD: ['0xe9e7cea3dedca5984780bafc599bd69add087d56'],
      BNB: []
    },
    43114: {
      USDC: ['0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e'],
      'USDC.E': ['0xa7d7079b0fead91f3e65f86e8915cb59c1a4c664'],
      USDT: ['0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7'],
      WAVAX: ['0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7'],
      AVAX: []
    }
  };

  // Every dataset an accounting subledger needs from the explorer.
  const DATASETS = [
    { action: 'txlist', label: 'Normal transactions' },
    { action: 'txlistinternal', label: 'Internal transactions' },
    { action: 'tokentx', label: 'ERC-20 token transfers' },
    { action: 'tokennfttx', label: 'ERC-721 NFT transfers' },
    { action: 'token1155tx', label: 'ERC-1155 transfers' },
    { action: 'txsBeaconWithdrawal', label: 'Staking withdrawals', chains: [1] },
    { action: 'getminedblocks', label: 'Mined blocks', chains: [1], paged: true }
  ];

  const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
  const lower = value => String(value ?? '').trim().toLowerCase();

  function networkByChain(chainId) {
    return NETWORKS.find(network => Number(network.chainId) === Number(chainId)) || null;
  }

  // Accepts a bare address or anything copied from an explorer, such as
  // https://basescan.org/address/0x.../#tokentxns, and detects the network.
  function parseAddressInput(text) {
    const value = String(text ?? '').trim();
    const match = value.match(/0x[a-fA-F0-9]{40}/);
    if (!match) return { address: '', network: null };
    let network = null;
    const host = value.match(/^(?:https?:\/\/)?([^/\s]+)/i);
    if (host && /\./.test(host[1]) && !EVM_ADDRESS.test(value)) {
      const name = host[1].toLowerCase().replace(/^www\./, '');
      network = NETWORKS.find(item => item.hosts.some(candidate => name === candidate)) || null;
    }
    return { address: match[0], network };
  }

  // Exact base-unit conversion: avoids floating-point loss for 18-decimal tokens.
  function toDecimalString(raw, decimals) {
    const digits = String(raw ?? '0').trim();
    if (!/^\d+$/.test(digits)) throw Error('Invalid base-unit value');
    const places = Number(decimals);
    if (!Number.isInteger(places) || places < 0 || places > 255) throw Error('Invalid decimals');
    const value = BigInt(digits);
    if (places === 0) return value.toString();
    const scale = 10n ** BigInt(places);
    const whole = value / scale;
    const fraction = (value % scale).toString().padStart(places, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  }

  // ---- Asset identity and exact amounts -------------------------------------
  // Anyone can create a token called "ETH", so a symbol alone never identifies a token. The network coin and
  // the official contracts above keep their plain ticker; every other token is its chain and contract.
  const assetNames = new Map();
  const PRICED_AS = { 'USDC.E': 'USDC', USDBC: 'USDC' };

  function chainOf(tx) {
    return Number(tx.chainId) || Number((NETWORKS.find(network => network.name === tx.network) || {}).chainId) || 0;
  }
  function officialSymbol(chainId, contract) {
    const listed = Object.entries(KNOWN_TOKENS[Number(chainId)] || {}).filter(([, list]) => list.includes(contract));
    return (listed.find(([, list]) => list[0] === contract) || listed[0] || [''])[0];
  }
  function assetId(tx) {
    const symbol = String(tx.asset || '').trim().toUpperCase(), contract = lower(tx.tokenContract);
    if (!contract) return symbol;
    const chain = chainOf(tx), official = tx.nft ? '' : officialSymbol(chain, contract);
    if (official) return official;
    const id = `${chain}:${contract}${tx.nft ? `#${tx.tokenId ?? ''}` : ''}`;
    if (!assetNames.has(id)) assetNames.set(id, symbol);
    return id;
  }
  // What the user reads: "ETH", or "ETH (0x1234…abcd)" for a token that only borrows the symbol.
  function assetLabel(id) {
    if (!assetNames.has(id)) return id;
    const contract = id.slice(id.indexOf(':') + 1).split('#')[0];
    return `${assetNames.get(id)} (${contract.slice(0, 6)}…${contract.slice(-4)})`;
  }
  // The ticker that may be used to look up a market price; '' when the symbol belongs to another coin.
  function priceTicker(id) {
    if (!assetNames.has(id)) return PRICED_AS[id] || id;
    const symbol = assetNames.get(id);
    return id.includes('#') || knownContractsFor(id.slice(0, id.indexOf(':')), symbol) ? '' : symbol;
  }

  // Amounts are added up as whole numbers with 36 decimal places, never as floating-point numbers.
  const UNIT_PLACES = 36;
  function toUnits(value) {
    const match = String(value ?? '').trim().match(/^(-?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i);
    if (!match || !(match[2] + match[3])) return 0n;
    const shift = UNIT_PLACES - match[3].length + Number(match[4] || 0);
    if (shift > 1000) return 0n;
    const digits = BigInt(match[2] + match[3]);
    const units = shift >= 0 ? digits * 10n ** BigInt(shift) : digits / 10n ** BigInt(-shift);
    return match[1] ? -units : units;
  }
  function unitsText(units) {
    return units < 0n ? `-${toDecimalString(-units, UNIT_PLACES)}` : toDecimalString(units, UNIT_PLACES);
  }
  // The exact chain amount, unless the user has since changed the quantity or fee by hand.
  function exactFee(tx) {
    if (!/^\d+$/.test(String(tx.feeRawWei ?? ''))) return '';
    const text = toDecimalString(tx.feeRawWei, 18);
    return Number(text) === Number(tx.fee) ? text : '';
  }
  function exactQty(tx) {
    if (tx.type === 'Fee' && Number(tx.qty) === Number(tx.fee) && exactFee(tx)) return exactFee(tx);
    return tx.qtyExact !== undefined && Number(tx.qtyExact) === Number(tx.qty) ? String(tx.qtyExact) : '';
  }
  const qtyUnits = tx => toUnits(exactQty(tx) || tx.qty);
  const feeUnits = tx => toUnits(exactFee(tx) || tx.fee);

  function gasFeeWei(row) {
    try {
      return (BigInt(String(row.gasUsed || '0')) * BigInt(String(row.gasPrice || '0'))).toString();
    } catch {
      return '0';
    }
  }

  function dateParts(timeStamp) {
    const seconds = Number(timeStamp);
    if (!Number.isFinite(seconds) || seconds <= 0) return { date: '', time: '' };
    const iso = new Date(seconds * 1000).toISOString();
    return { date: iso.slice(0, 10), time: iso };
  }

  function rowKey(action, row) {
    if (action === 'txsBeaconWithdrawal') return `w:${row.withdrawalIndex}`;
    if (action === 'getminedblocks') return `b:${row.blockNumber}`;
    return [row.hash, row.logIndex ?? '', row.traceId ?? '', row.tokenID ?? '', row.contractAddress ?? '', row.from ?? '', row.to ?? '', row.value ?? row.tokenValue ?? ''].join(':').toLowerCase();
  }

  function friendlyError(message, network) {
    const text = String(message || 'Etherscan returned an error');
    const lowered = text.toLowerCase();
    if (lowered.includes('invalid api key') || lowered.includes('missing/invalid api key')) return 'Etherscan rejected the API key. Check it in your Etherscan account (API Dashboard) and try again.';
    if (lowered.includes('free api access is not supported') || lowered.includes('not supported for this chain')) return `${network ? network.name : 'This network'} needs a paid Etherscan API plan. Ethereum, Arbitrum and Polygon work with a free key.`;
    if (lowered.includes('invalid address')) return 'Etherscan says this is not a valid address.';
    return text;
  }

  function isEmptyResult(data) {
    const message = lower(typeof data.result === 'string' ? data.result : data.message);
    return message.includes('no transactions') || message.includes('no records') || message.includes('no data') || message.includes('no token transfers');
  }

  // Calls one Etherscan action, retrying rate limits, and returns the result array.
  async function callEtherscan(params, options) {
    const { fetchJson, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), baseUrl = 'https://api.etherscan.io/v2/api', network } = options;
    const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
    for (let attempt = 0; ; attempt++) {
      const data = await fetchJson(`${baseUrl}?${query}`);
      if (Array.isArray(data?.result)) return data.result;
      if (data && typeof data.result === 'string' && /^(0x)?[0-9a-f]+$/i.test(data.result) && data.status === '1') return data.result;
      if (data && data.result && typeof data.result === 'object' && data.jsonrpc) return data.result;
      if (data && isEmptyResult(data)) return [];
      const message = String(data?.result || data?.message || '');
      if (/rate limit/i.test(message) && attempt < 4) {
        await sleep(1100 * (attempt + 1));
        continue;
      }
      throw Error(friendlyError(message, network));
    }
  }

  // Fetches a complete dataset. Etherscan returns at most 10,000 rows per query
  // window, so the window slides forward by block number until a short page.
  async function fetchDataset(dataset, context) {
    const { address, chainId, key, onProgress = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = context;
    const pageSize = 1000;
    const rows = [];
    const seen = new Set();
    const keep = batch => {
      let fresh = 0;
      for (const row of batch) {
        const id = rowKey(dataset.action, row);
        if (seen.has(id)) continue;
        seen.add(id);
        rows.push(row);
        fresh++;
      }
      return fresh;
    };
    if (dataset.paged) {
      for (let page = 1; page <= 50; page++) {
        onProgress({ action: dataset.action, label: dataset.label, count: rows.length, page });
        const batch = await callEtherscan({ chainid: chainId, module: 'account', action: dataset.action, address, blocktype: 'blocks', page, offset: pageSize, apikey: key }, context);
        keep(batch);
        if (batch.length < pageSize) break;
        await sleep(220);
      }
      return rows;
    }
    let startblock = 0;
    let page = 1;
    for (let guard = 0; guard < 10000; guard++) {
      onProgress({ action: dataset.action, label: dataset.label, count: rows.length, page });
      const batch = await callEtherscan({ chainid: chainId, module: 'account', action: dataset.action, address, startblock, endblock: 999999999, page, offset: pageSize, sort: 'asc', apikey: key }, context);
      const fresh = keep(batch);
      if (batch.length < pageSize) return rows;
      const lastBlock = Number(batch[batch.length - 1].blockNumber);
      if (!Number.isFinite(lastBlock)) throw Error(`${dataset.label}: Etherscan returned rows without block numbers.`);
      if (lastBlock > startblock) {
        // Restart the window at the last block (inclusive); duplicates are dropped by key.
        startblock = lastBlock;
        page = 1;
      } else {
        // Over 1,000 rows inside one block: page through that block.
        if (!fresh || page >= 10) throw Error(`${dataset.label}: could not page past block ${lastBlock}. No rows were saved.`);
        page++;
      }
      await sleep(220);
    }
    throw Error(`${dataset.label}: pagination did not finish.`);
  }

  async function fetchHistory(context) {
    const network = networkByChain(context.chainId);
    if (!network) throw Error('Choose a supported EVM network.');
    if (!EVM_ADDRESS.test(String(context.address || ''))) throw Error('Enter a valid public EVM address (0x followed by 40 hexadecimal characters).');
    if (!String(context.key || '').trim()) throw Error('Enter your Etherscan API key.');
    const datasets = {};
    for (const dataset of DATASETS) {
      if (dataset.chains && !dataset.chains.includes(Number(context.chainId))) continue;
      datasets[dataset.action] = await fetchDataset(dataset, { ...context, network });
      (context.onProgress || (() => {}))({ action: dataset.action, label: dataset.label, count: datasets[dataset.action].length, done: true });
    }
    return datasets;
  }

  function explorerTxUrl(network, hash) {
    return network && hash ? `${network.explorer}/tx/${hash}` : '';
  }

  // Turns raw explorer rows into ledger records. Failed transactions keep only
  // their gas fee; zero-value token transfers (address poisoning) are counted, not booked.
  function normalizeHistory(datasets, options) {
    const network = networkByChain(options.chainId);
    if (!network) throw Error('Unsupported network.');
    const wallet = lower(options.address);
    const hidden = new Set((options.hiddenContracts || []).map(lower));
    const records = [];
    const stats = { failed: 0, zeroValue: 0, invalid: 0, hiddenSkipped: 0, nft: 0, unrelated: 0 };
    const zeroValueByContract = {};
    const poisoning = [];
    const failedHashes = new Set();
    const feeByHash = {};
    const base = {
      price: 0, chainId: network.chainId, network: network.name, wallet: options.address,
      accountId: `${network.id}:${wallet}`, syncedBy: 'wallet-sync'
    };
    const native = network.nativeAsset;

    for (const row of datasets.txlist || []) {
      const hash = lower(row.hash);
      const from = lower(row.from), to = lower(row.to);
      const outgoing = from === wallet, incoming = to === wallet;
      // A row that neither comes from nor goes to this wallet belongs to another wallet's history.
      if (!outgoing && !incoming) { stats.unrelated++; continue; }
      const failed = String(row.isError) === '1' || String(row.txreceipt_status) === '0';
      const feeWei = outgoing ? gasFeeWei(row) : '0';
      const fee = Number(toDecimalString(feeWei, 18));
      if (outgoing && fee > 0) feeByHash[hash] = fee;
      const { date, time } = dateParts(row.timeStamp);
      const source = `etherscan-${network.id}-native`;
      const common = {
        ...base, date, time, txHash: hash, from, to, blockNumber: String(row.blockNumber || ''),
        nonce: row.nonce, methodId: row.methodId || '', functionName: row.functionName || '',
        explorerUrl: explorerTxUrl(network, hash), eventKind: 'native'
      };
      if (failed) {
        failedHashes.add(hash);
        stats.failed++;
        if (outgoing && fee > 0) {
          records.push({ ...common, asset: native, type: 'Fee', qty: fee, fee, feeAsset: native, feeRawWei: feeWei, failed: true, source, sourceKey: `${source}:${hash}:network-fee:${native}`, notes: `Failed transaction on ${network.name}: no funds moved, only gas was paid` });
        }
        continue;
      }
      let qtyText;
      try { qtyText = toDecimalString(row.value ?? '0', 18); } catch { stats.invalid++; continue; }
      const qty = Number(qtyText);
      if (qty === 0) {
        if (outgoing && fee > 0) {
          records.push({ ...common, asset: native, type: 'Fee', qty: fee, fee, feeAsset: native, feeRawWei: feeWei, source, sourceKey: `${source}:${hash}:network-fee:${native}`, notes: `${network.name} gas fee${row.functionName ? ` for ${String(row.functionName).split('(')[0]}` : ''}` });
        }
        continue;
      }
      const type = outgoing && incoming ? 'Transfer' : outgoing ? 'Withdrawal' : incoming ? 'Deposit' : 'Transfer';
      records.push({
        ...common, asset: native, type, qty, qtyExact: qtyText, rawValue: String(row.value), tokenDecimals: 18,
        fee: outgoing ? fee : 0, feeAsset: outgoing && fee > 0 ? native : undefined, feeRawWei: feeWei,
        source, sourceKey: `${source}:${hash}:0:${native}`,
        notes: `${network.name} ${type.toLowerCase()} ${outgoing ? `to ${to}` : `from ${from}`}`
      });
    }

    // Etherscan does not number token events, so one transaction that moves the same symbol twice would give
    // both records the same key and lose one. The first keeps the plain key, so earlier syncs still match.
    const usedKeys = new Set();
    const uniqueKey = (key, detail) => {
      let result = key;
      if (usedKeys.has(result)) result = `${key}:${detail}`;
      for (let n = 2; usedKeys.has(result); n++) result = `${key}:${detail}:${n}`;
      usedKeys.add(result);
      return result;
    };
    const internalIndex = {};
    for (const row of datasets.txlistinternal || []) {
      const hash = lower(row.hash);
      if (String(row.isError) === '1') { stats.failed++; continue; }
      let qtyText;
      try { qtyText = toDecimalString(row.value ?? '0', 18); } catch { stats.invalid++; continue; }
      const qty = Number(qtyText);
      if (qty === 0) continue;
      const from = lower(row.from), to = lower(row.to);
      const outgoing = from === wallet, incoming = to === wallet;
      if (!outgoing && !incoming) continue;
      internalIndex[hash] = (internalIndex[hash] || 0) + 1;
      const traceId = row.traceId !== undefined && row.traceId !== '' ? row.traceId : `n${internalIndex[hash]}`;
      const { date, time } = dateParts(row.timeStamp);
      const source = `etherscan-${network.id}-internal`;
      const type = outgoing && incoming ? 'Transfer' : outgoing ? 'Withdrawal' : 'Deposit';
      records.push({
        ...base, date, time, asset: native, type, qty, qtyExact: qtyText, rawValue: String(row.value), tokenDecimals: 18,
        fee: 0, txHash: hash, from, to, traceId, blockNumber: String(row.blockNumber || ''), eventKind: 'internal',
        explorerUrl: explorerTxUrl(network, hash), source, sourceKey: `${source}:${hash}:${traceId}:${native}`,
        notes: `${network.name} internal ${type.toLowerCase()} (contract call) ${outgoing ? `to ${to}` : `from ${from}`}`
      });
    }

    const tokenRow = (row, kind) => {
      const hash = lower(row.hash);
      const contract = lower(row.contractAddress);
      const from = lower(row.from), to = lower(row.to);
      const outgoing = from === wallet, incoming = to === wallet;
      if (!outgoing && !incoming) return;
      if (failedHashes.has(hash)) return;
      const symbolRaw = String(row.tokenSymbol || '').trim();
      const symbol = (symbolRaw || (kind === 'erc20' ? 'TOKEN' : 'NFT')).toUpperCase();
      let qtyText;
      if (kind === 'erc721') qtyText = '1';
      else if (kind === 'erc1155') qtyText = String(row.tokenValue ?? '0');
      else {
        const decimals = Number(row.tokenDecimal === '' || row.tokenDecimal === undefined ? 0 : row.tokenDecimal);
        try { qtyText = toDecimalString(row.value ?? '0', decimals); } catch { stats.invalid++; return; }
      }
      const qty = Number(qtyText);
      if (!Number.isFinite(qty)) { stats.invalid++; return; }
      if (qty === 0) {
        stats.zeroValue++;
        zeroValueByContract[contract] = (zeroValueByContract[contract] || 0) + 1;
        // Zero-value transfer: an address-poisoning attempt. Keep who planted which look-alike address.
        if (poisoning.length < 1000) {
          const when = dateParts(row.timeStamp);
          poisoning.push({ hash, date: when.date, time: when.time, contract, symbol: symbolRaw || symbol, from, to, counterparty: outgoing ? to : from, direction: outgoing ? 'out' : 'in', official: isOfficialContract(network.chainId, contract) });
        }
        return;
      }
      if (hidden.has(contract)) { stats.hiddenSkipped++; return; }
      if (kind !== 'erc20') stats.nft++;
      const { date, time } = dateParts(row.timeStamp);
      const source = `etherscan-${network.id}-${kind}`;
      const type = outgoing && incoming ? 'Transfer' : outgoing ? 'Withdrawal' : 'Deposit';
      const eventIndex = row.logIndex ?? '0';
      const nftPart = kind === 'erc20' ? '' : `:${row.tokenID ?? ''}`;
      records.push({
        ...base, date, time, asset: symbol, type, qty, qtyExact: qtyText, fee: 0,
        rawValue: String(kind === 'erc20' ? row.value : qtyText),
        tokenDecimals: kind === 'erc20' ? Number(row.tokenDecimal || 0) : 0,
        tokenContract: contract, tokenName: String(row.tokenName || ''), tokenSymbolRaw: symbolRaw,
        tokenId: kind === 'erc20' ? undefined : String(row.tokenID ?? ''), nft: kind !== 'erc20' || undefined,
        txHash: hash, from, to, logIndex: row.logIndex, blockNumber: String(row.blockNumber || ''), eventKind: kind,
        explorerUrl: explorerTxUrl(network, hash), source,
        sourceKey: uniqueKey(`${source}:${hash}:${eventIndex}:${symbol}${nftPart}`, `${contract}:${from}:${to}:${row.value ?? qtyText}`),
        notes: `${network.name} ${kind.toUpperCase()} ${type.toLowerCase()} ${outgoing ? `to ${to}` : `from ${from}`}`
      });
    };
    for (const row of datasets.tokentx || []) tokenRow(row, 'erc20');
    for (const row of datasets.tokennfttx || []) tokenRow(row, 'erc721');
    for (const row of datasets.token1155tx || []) tokenRow(row, 'erc1155');

    for (const row of datasets.txsBeaconWithdrawal || []) {
      let qtyText;
      try { qtyText = toDecimalString(row.amount ?? '0', 9); } catch { stats.invalid++; continue; }
      const qty = Number(qtyText);
      if (!qty) continue;
      const { date, time } = dateParts(row.timestamp);
      const source = `etherscan-${network.id}-beacon`;
      records.push({
        ...base, date, time, asset: native, type: 'Deposit', category: 'Income', qty, qtyExact: qtyText, fee: 0,
        blockNumber: String(row.blockNumber || ''), withdrawalIndex: String(row.withdrawalIndex), validatorIndex: String(row.validatorIndex || ''),
        eventKind: 'beacon', source, sourceKey: `${source}:${row.withdrawalIndex}:${native}`,
        notes: `Staking withdrawal from validator ${row.validatorIndex} (principal or rewards: review)`
      });
    }

    for (const row of datasets.getminedblocks || []) {
      let qtyText;
      try { qtyText = toDecimalString(row.blockReward ?? '0', 18); } catch { stats.invalid++; continue; }
      const qty = Number(qtyText);
      if (!qty) continue;
      const { date, time } = dateParts(row.timeStamp);
      const source = `etherscan-${network.id}-mined`;
      records.push({
        ...base, date, time, asset: native, type: 'Reward', qty, qtyExact: qtyText, fee: 0,
        blockNumber: String(row.blockNumber || ''), eventKind: 'mined', source,
        sourceKey: `${source}:${row.blockNumber}:${native}`, notes: `Block reward for block ${row.blockNumber}`
      });
    }

    records.sort((a, b) => String(a.time).localeCompare(String(b.time)) || Number(a.blockNumber) - Number(b.blockNumber));
    const lastBlock = records.reduce((max, record) => Math.max(max, Number(record.blockNumber) || 0), 0);
    return { records, stats, zeroValueByContract, poisoning, failedHashes: [...failedHashes], feeByHash, lastBlock, network };
  }

  // ---- Balances -----------------------------------------------------------

  const IN_TYPES = new Set(['deposit', 'reward', 'buy']);
  const OUT_TYPES = new Set(['withdrawal', 'sell', 'fee']);

  function belongsToWallet(tx, address, network) {
    if (lower(tx.wallet) !== lower(address)) return false;
    if (tx.chainId !== undefined && tx.chainId !== null && tx.chainId !== '' && Number(tx.chainId) !== Number(network.chainId)) return false;
    if (tx.network && tx.network !== network.name) return false;
    return true;
  }

  // Asset identity on chain: the native coin, or the token contract.
  function assetKey(tx, network) {
    if (tx.tokenContract) return lower(tx.tokenContract);
    if (String(tx.asset || '').toUpperCase() === network.nativeAsset) return 'native';
    return `symbol:${String(tx.asset || '').toUpperCase()}`;
  }

  function signedChange(tx, network) {
    const type = lower(tx.type);
    const qty = Number(tx.qty) || 0, units = qtyUnits(tx);
    const change = IN_TYPES.has(type) ? qty : OUT_TYPES.has(type) ? -qty : 0;
    const feeAsset = String(tx.feeAsset || '').toUpperCase();
    const feeApplies = Number(tx.fee) > 0 && type !== 'fee' && feeAsset === network.nativeAsset;
    return {
      change, fee: feeApplies ? Number(tx.fee) : 0,
      changeUnits: IN_TYPES.has(type) ? units : OUT_TYPES.has(type) ? -units : 0n, feeUnits: feeApplies ? feeUnits(tx) : 0n,
      // Records saved by old versions have no exact amount, so their total can be off in the last digits.
      rounded: Boolean(tx.txHash) && ((change !== 0 && !exactQty(tx)) || (feeApplies && !exactFee(tx)))
    };
  }

  function softwareBalances(transactions, address, chainId) {
    const network = networkByChain(chainId);
    const balances = {};
    const ensure = (key, tx) => balances[key] || (balances[key] = {
      key, asset: key === 'native' ? network.nativeAsset : String(tx.asset || '').toUpperCase(),
      contract: key === 'native' || key.startsWith('symbol:') ? '' : key, name: tx.tokenName || '',
      decimals: key === 'native' ? 18 : tx.tokenDecimals, qty: 0, units: 0n, count: 0
    });
    for (const tx of transactions) {
      if (!belongsToWallet(tx, address, network) || tx.nft) continue;
      const key = assetKey(tx, network);
      const entry = ensure(key, tx);
      const { changeUnits, feeUnits: fee, rounded } = signedChange(tx, network);
      entry.units += changeUnits;
      entry.count++;
      if (rounded) entry.rounded = true;
      if (fee) {
        const native = ensure('native', { asset: network.nativeAsset });
        native.units -= fee;
        if (rounded) native.rounded = true;
      }
    }
    for (const entry of Object.values(balances)) {
      entry.exact = unitsText(entry.units);
      entry.qty = Number(entry.exact);
      // Optimism and Base also charge an L1 data fee that is not in the records.
      if (network.opStack) entry.rounded = true;
    }
    return balances;
  }

  function nearlyEqual(a, b) {
    const scale = Math.max(1, Math.abs(a), Math.abs(b));
    return Math.abs(a - b) <= 1e-9 * scale;
  }

  function compareBalances(software, onchain) {
    const keys = new Set([...Object.keys(software), ...Object.keys(onchain)]);
    return [...keys].map(key => {
      const local = software[key] || null;
      const chain = onchain[key] || null;
      const softwareQty = local ? local.qty : 0;
      const chainQty = chain && Number.isFinite(chain.qty) ? chain.qty : null;
      const exact = chainQty !== null && chain.exact !== undefined && (!local || (local.exact !== undefined && !local.rounded));
      const gap = exact ? unitsText(toUnits(chain.exact) - toUnits(local ? local.exact : 0)) : '';
      const difference = chainQty === null ? null : exact ? Number(gap) : chainQty - softwareQty;
      const same = exact ? gap === '0' : chainQty !== null && nearlyEqual(chainQty, softwareQty);
      return {
        key, asset: (local || chain).asset, contract: (local || chain).contract || '', name: (local || chain).name || '',
        software: softwareQty, onchain: chainQty, difference, differenceExact: gap,
        status: chainQty === null ? (chain && chain.error ? 'error' : 'not-checked') : same ? 'match' : 'difference',
        error: chain && chain.error ? chain.error : ''
      };
    }).sort((a, b) => (a.key === 'native' ? -1 : b.key === 'native' ? 1 : 0) || String(a.asset).localeCompare(String(b.asset)));
  }

  // ---- Diagnosis ----------------------------------------------------------

  // Finds why the software differs from the chain. Each cause lists the exact
  // records to add, remove or correct so the user can fix them one group at a time.
  function diagnose(transactions, fetched, address, chainId) {
    const network = networkByChain(chainId);
    const walletTxs = transactions.filter(tx => belongsToWallet(tx, address, network));
    const fetchedByKey = new Map(fetched.records.map(record => [record.sourceKey, record]));
    const failed = new Set(fetched.failedHashes || []);
    const causes = [];
    const handled = new Set();

    // 1. The same movement booked twice (e.g. Etherscan CSV import plus API sync).
    // Only groups that include the explorer's own record are judged: that record is
    // kept and every other copy of the same hash, asset and amount is removed.
    const groups = new Map();
    for (const tx of walletTxs) {
      if (!tx.txHash) continue;
      const identity = [lower(tx.txHash), String(tx.asset || '').toUpperCase(), Number(tx.qty).toPrecision(12), tx.tokenId || ''].join('|');
      if (!groups.has(identity)) groups.set(identity, []);
      groups.get(identity).push(tx);
    }
    const duplicateRemovals = [];
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const keptKeys = new Set();
      const apiCopies = group.filter(tx => fetchedByKey.has(tx.sourceKey));
      if (!apiCopies.length) continue;
      for (const tx of group) {
        if (fetchedByKey.has(tx.sourceKey) && !keptKeys.has(tx.sourceKey)) { keptKeys.add(tx.sourceKey); continue; }
        duplicateRemovals.push(tx);
      }
    }
    duplicateRemovals.forEach(tx => handled.add(tx.id));
    if (duplicateRemovals.length) causes.push({ code: 'duplicate', title: 'Duplicate records', fix: 'remove', records: duplicateRemovals, explain: 'The same on-chain movement is recorded more than once, often after importing an Etherscan CSV and also syncing. The extra copies are removed; one copy is kept.' });

    // 2. Failed transactions recorded as if funds moved.
    const failedRows = walletTxs.filter(tx => !handled.has(tx.id) && failed.has(lower(tx.txHash)) && lower(tx.type) !== 'fee');
    failedRows.forEach(tx => handled.add(tx.id));
    if (failedRows.length) causes.push({ code: 'failed', title: 'Failed transactions booked as transfers', fix: 'remove', records: failedRows, explain: 'These transactions failed on chain, so no funds moved; only gas was paid. The transfer rows are removed and the gas fee is added as a separate Fee record.' });

    // 3. Quantity or fee edited away from the chain.
    const corrections = [];
    for (const tx of walletTxs) {
      if (handled.has(tx.id)) continue;
      const chain = fetchedByKey.get(tx.sourceKey);
      if (!chain) continue;
      const qtyOff = !nearlyEqual(Number(tx.qty) || 0, Number(chain.qty) || 0);
      const feeOff = !nearlyEqual(Number(tx.fee) || 0, Number(chain.fee) || 0);
      const dirOff = Math.sign(signedChange(tx, network).change) !== Math.sign(signedChange(chain, network).change);
      if (qtyOff || feeOff || dirOff) corrections.push({ tx, chain, qtyOff, feeOff, dirOff });
    }
    corrections.forEach(item => handled.add(item.tx.id));
    if (corrections.length) causes.push({ code: 'mismatch', title: 'Quantity, fee or direction differs from the chain', fix: 'correct', records: corrections.map(item => item.tx), corrections, explain: 'These records match an on-chain event but their amount, gas fee or direction was changed. The on-chain values are restored; category, notes and prices are kept.' });

    // 4. On-chain events the software does not have.
    const present = new Set(walletTxs.map(tx => tx.sourceKey));
    const missing = fetched.records.filter(record => !present.has(record.sourceKey));
    if (missing.length) causes.push({ code: 'missing', title: 'Missing on-chain records', fix: 'add', records: missing, explain: 'These movements are on the blockchain but not in the software. They are added for review.' });

    // 5. Records in the software that the chain does not have.
    const fetchedSourcePrefix = `etherscan-${network.id}-`;
    const extras = walletTxs.filter(tx => !handled.has(tx.id) && !fetchedByKey.has(tx.sourceKey) && !(tx.nft) && lower(tx.source) !== 'balance-adjustment');
    const apiExtras = extras.filter(tx => String(tx.source || '').startsWith(fetchedSourcePrefix));
    const otherExtras = extras.filter(tx => !String(tx.source || '').startsWith(fetchedSourcePrefix));
    if (apiExtras.length) causes.push({ code: 'stale', title: 'Synced records no longer on chain', fix: 'remove', records: apiExtras, explain: 'These were synced earlier but the explorer no longer returns them (for example a record from an older sync version or a hidden token). They are removed.' });
    if (otherExtras.length) causes.push({ code: 'unmatched', title: 'Manual or CSV records with no on-chain match', fix: 'remove', optional: true, records: otherExtras, explain: 'These were entered by hand or imported from a file for this wallet, and no matching on-chain event was found. Check each one; remove it only if it is wrong.' });

    return causes;
  }

  // Balance per asset after applying the selected fixes, without touching data.
  function projectAfterFixes(transactions, causes, address, chainId) {
    const removeIds = new Set();
    const corrected = new Map();
    const added = [];
    for (const cause of causes) {
      if (cause.fix === 'remove' && !cause.optional) cause.records.forEach(tx => removeIds.add(tx.id));
      if (cause.fix === 'correct') cause.corrections.forEach(item => corrected.set(item.tx.id, { ...item.tx, qty: item.chain.qty, fee: item.chain.fee, feeAsset: item.chain.feeAsset, type: item.chain.type }));
      if (cause.fix === 'add') added.push(...cause.records);
    }
    const projected = transactions.filter(tx => !removeIds.has(tx.id)).map(tx => corrected.get(tx.id) || tx).concat(added);
    return softwareBalances(projected, address, chainId);
  }

  function residualCauses(comparison, network) {
    return comparison.filter(row => row.status === 'difference').map(row => {
      const hints = [];
      if (row.key === 'native' && network.opStack && row.difference < 0) hints.push(`${network.name} also charges an L1 data fee that the explorer lists separately; it is not included in the gas fee.`);
      if (/^(STETH|ATOKEN|A[A-Z]{2,5})$/.test(row.asset) || /aave|lido|rebase/i.test(row.name)) hints.push('Rebasing tokens such as stETH or Aave aTokens grow without a transfer event.');
      if (row.key !== 'native') hints.push('Tokens with transfer taxes, rebases or airdrops sent without a Transfer event change balances without a matching record.');
      hints.push('A transaction that is still pending, or history older than the explorer keeps, can also cause this.');
      return { ...row, hints };
    });
  }

  // ---- Fake token detection -------------------------------------------------

  const URL_PATTERN = /(https?:|www\.|t\.me|\.(com|io|org|net|xyz|app|finance|gift|site|online|pro|cc|ly|me|vip|top|club|link|claims?|events?)\b)/i;
  const BAIT_PATTERN = /\b(claim|visit|reward|airdrop|voucher|bonus|gift|free|redeem|access|eligible|bounty|distribution)\b/i;
  const NON_ASCII = /[^\x20-\x7e]/;

  function knownContractsFor(chainId, symbol) {
    const table = KNOWN_TOKENS[Number(chainId)] || {};
    if (Object.prototype.hasOwnProperty.call(table, symbol)) return table[symbol];
    // Only BNB Smart Chain has widely used tokens that are really called BTC or ETH.
    return Number(chainId) !== 56 && ['BTC', 'ETH'].includes(symbol) ? [] : null;
  }

  function isOfficialContract(chainId, contract) {
    const table = KNOWN_TOKENS[Number(chainId)] || {};
    return Object.values(table).some(list => list.includes(lower(contract)));
  }

  // Hashes of transactions this wallet itself signed (it paid the gas).
  function walletSentHashes(transactions, address, chainId) {
    const network = networkByChain(chainId);
    const wallet = lower(address);
    const sent = new Set();
    for (const tx of transactions) {
      if (belongsToWallet(tx, address, network) && !tx.tokenContract && lower(tx.from) === wallet && tx.txHash) sent.add(lower(tx.txHash));
    }
    return sent;
  }

  // Zero-value transfers are NOT a fake-token signal: address poisoners call the
  // real USDC/USDT contracts with amount 0. They are counted at sync time instead.
  // Spoofed transfers are: a fake token emits "sent from your wallet" events inside
  // transactions your wallet never signed, to plant a look-alike address in history.
  function fakeTokenCandidates(transactions, address, chainId, options = {}) {
    const network = networkByChain(chainId);
    const wallet = lower(address);
    const trusted = new Set((options.trustedContracts || []).map(lower));
    const priced = options.isPriced || (() => false);
    const tokens = new Map();
    const sentHashes = walletSentHashes(transactions, address, chainId);
    const calledContracts = new Set();
    for (const tx of transactions) if (!tx.tokenContract && lower(tx.from) === wallet && belongsToWallet(tx, address, network)) calledContracts.add(lower(tx.to));
    for (const tx of transactions) {
      if (!belongsToWallet(tx, address, network)) continue;
      if (!tx.tokenContract) continue;
      const contract = lower(tx.tokenContract);
      if (!tokens.has(contract)) tokens.set(contract, { contract, symbol: String(tx.tokenSymbolRaw || tx.asset || ''), name: String(tx.tokenName || ''), records: [], incoming: 0, outgoing: 0, spoofedIds: [], units: 0n, used: calledContracts.has(contract), nft: Boolean(tx.nft) });
      const token = tokens.get(contract);
      token.records.push(tx);
      token.units += signedChange(tx, network).changeUnits;
      if (tx.txHash && sentHashes.has(lower(tx.txHash))) token.used = true;
      if (lower(tx.type) === 'deposit') token.incoming++;
      if (lower(tx.type) === 'withdrawal' || lower(tx.type) === 'sell') {
        token.outgoing++;
        if (tx.txHash && sentHashes.size && !sentHashes.has(lower(tx.txHash))) token.spoofedIds.push(tx.id);
      }
    }
    const results = [];
    for (const token of tokens.values()) {
      if (trusted.has(token.contract) || isOfficialContract(chainId, token.contract)) continue;
      token.spoofed = token.spoofedIds.length;
      const strong = [], weak = [];
      const text = `${token.symbol} ${token.name}`;
      const symbol = token.symbol.toUpperCase();
      if (URL_PATTERN.test(text)) strong.push('Name or symbol contains a website or link');
      if (BAIT_PATTERN.test(text)) strong.push('Name uses bait words such as "claim", "reward" or "visit"');
      if (NON_ASCII.test(token.symbol) || NON_ASCII.test(token.name)) strong.push('Uses look-alike or hidden characters to imitate a real token');
      const official = knownContractsFor(chainId, symbol);
      if (official) strong.push(`Uses the ${symbol} symbol but is not the official ${symbol} contract on ${network.name}`);
      const looksFake = strong.length > 0;
      if (token.spoofed && sentHashes.size) strong.push(`${token.spoofed} fake "sent" transfer${token.spoofed === 1 ? '' : 's'} in transactions this wallet never signed (address poisoning)`);
      if (!official && token.incoming && !token.outgoing && !token.nft && !token.records.some(priced)) weak.push('Only ever received, never sent, and has no market price');
      if (token.nft && token.incoming && !token.outgoing && (URL_PATTERN.test(text) || BAIT_PATTERN.test(text))) strong.push('Unsolicited NFT with a link or bait name');
      if (!strong.length && !weak.length) continue;
      // Left out of every total without asking, unless the wallet itself ever used the token. Unsigned sends alone
      // are not proof (gasless trades look the same) until more was "sent" than the wallet ever received.
      const excluded = strong.length > 0 && !token.used && (looksFake || token.units < 0n);
      results.push({ ...token, reasons: [...strong, ...weak], verdict: strong.length ? 'likely' : 'review', excluded });
    }
    return results.sort((a, b) => (a.verdict === b.verdict ? 0 : a.verdict === 'likely' ? -1 : 1) || a.symbol.localeCompare(b.symbol));
  }

  // Every record of a token that is left out of the totals, over all wallets.
  // trusted: [{ chainId, contract }], the tokens the user marked as not fake.
  function likelyFakeRecords(transactions, trusted = []) {
    const wallets = new Map();
    for (const tx of transactions) {
      const chain = chainOf(tx);
      if (!tx.wallet || !networkByChain(chain)) continue;
      const key = `${chain}:${lower(tx.wallet)}`;
      if (!wallets.has(key)) wallets.set(key, { chain, address: tx.wallet, rows: [], tokens: false });
      wallets.get(key).rows.push(tx);
      if (tx.tokenContract) wallets.get(key).tokens = true;
    }
    const fakes = new Set();
    for (const { chain, address, rows, tokens } of wallets.values()) {
      if (!tokens) continue;
      const trustedContracts = trusted.filter(item => Number(item.chainId) === chain).map(item => item.contract);
      for (const token of fakeTokenCandidates(rows, address, chain, { trustedContracts })) if (token.excluded) token.records.forEach(tx => fakes.add(tx));
    }
    return fakes;
  }

  // ---- Block-explorer CSV exports (Etherscan, BscScan, Basescan, Arbiscan, Polygonscan, Snowscan) ----
  // Each export tab (Transactions, Internal Txns, Token Transfers, NFT Transfers) is a separate file.
  // Rows are mapped to the same shape as the API so normalizeHistory books them identically.
  const CSV_KINDS = {
    txlist: 'Transactions', txlistinternal: 'Internal transactions', tokentx: 'Token transfers (ERC-20)',
    tokennfttx: 'NFT transfers (ERC-721)', token1155tx: 'NFT transfers (ERC-1155)'
  };
  function csvHeaderKey(header) { return String(header || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function parseCsvTable(text) {
    const rows = []; let row = [], cell = '', quoted = false;
    const src = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < src.length; i++) {
      const c = src[i], n = src[i + 1];
      if (c === '"' && quoted && n === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = !quoted;
      else if (c === ',' && !quoted) { row.push(cell); cell = ''; }
      else if ((c === '\n' || c === '\r') && !quoted) { if (c === '\r' && n === '\n') i++; row.push(cell); if (row.some(x => x.trim())) rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    row.push(cell); if (row.some(x => x.trim())) rows.push(row);
    if (!rows.length) return { headers: [], rows: [] };
    const headers = rows.shift().map(csvHeaderKey);
    return { headers, rows: rows.map(r => Object.fromEntries(headers.map((h, i) => [h, String(r[i] ?? '').trim()]))) };
  }
  // "1,234.5" -> { digits: '12345', decimals: 1 }. Handles scientific notation and thousands commas.
  function decimalToUnits(text) {
    let s = String(text ?? '').replace(/[,\s"]/g, '');
    if (!s) return { digits: '0', decimals: 0 };
    if (/e/i.test(s)) { const n = Number(s); if (!Number.isFinite(n)) throw Error('Invalid amount'); s = n.toFixed(20); }
    if (s.startsWith('-')) s = s.slice(1);
    if (!/^\d*\.?\d*$/.test(s) || s === '.') throw Error('Invalid amount');
    let [whole, frac = ''] = s.split('.');
    frac = frac.replace(/0+$/, '');
    const digits = ((whole || '0') + frac).replace(/^0+(?=\d)/, '');
    return { digits: digits || '0', decimals: frac.length };
  }
  function unitsToBase(text, places) {
    const { digits, decimals } = decimalToUnits(text);
    if (decimals > places) {
      const cut = digits.slice(0, digits.length - (decimals - places));
      return cut.replace(/^0+(?=\d)/, '') || '0';
    }
    return (digits + '0'.repeat(places - decimals)).replace(/^0+(?=\d)/, '') || '0';
  }
  function csvTimestamp(row) {
    const unix = row.unixtimestamp || row.timestamp || row.timestampunix;
    if (/^\d{9,13}$/.test(unix || '')) return String(unix.length === 13 ? Math.floor(Number(unix) / 1000) : Number(unix));
    const text = row.datetimeutc || row.datetime || row.date || '';
    const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
    return Number.isFinite(ms) ? String(Math.floor(ms / 1000)) : '';
  }
  function csvField(row, names) { for (const name of names) if (row[name] !== undefined && row[name] !== '') return row[name]; return ''; }
  function detectExplorerCsv(headers) {
    const has = name => headers.includes(name);
    const valueIn = headers.find(h => /^valuein/.test(h));
    const hasHash = ['txhash', 'transactionhash', 'hash'].some(has);
    if (!hasHash) return null;
    if (valueIn && (has('parenttxfrom') || has('txto') || has('parenttxto'))) return 'txlistinternal';
    if (valueIn) return 'txlist';
    const hasTokenId = ['tokenid', 'tokenidnumber', 'nfttokenid'].some(has);
    const hasQty = ['tokenvalue', 'quantity', 'value', 'tokenquantity', 'amount'].some(has);
    if (hasTokenId) return hasQty ? 'token1155tx' : 'tokennfttx';
    if (hasQty && ['from', 'fromaddress'].some(has)) return 'tokentx';
    return null;
  }
  function csvNativeSymbol(headers) {
    const header = headers.find(h => /^valuein/.test(h));
    return header ? header.replace(/^valuein/, '').toUpperCase() : '';
  }
  function csvFailed(row) {
    const status = String(row.status || '').toLowerCase();
    return /error|fail|revert/.test(status) || Boolean(row.errcode);
  }
  // Parse one explorer CSV file into API-shaped rows.
  function parseExplorerCsv(text) {
    const { headers, rows } = parseCsvTable(text);
    const kind = detectExplorerCsv(headers);
    if (!kind) return { kind: null, label: 'Not a block-explorer export', rows: [], nativeSymbol: '', headers };
    const nativeSymbol = csvNativeSymbol(headers);
    const sym = nativeSymbol.toLowerCase();
    const out = [];
    const seen = {};
    let invalid = 0, noContract = 0;
    for (const row of rows) {
      const hash = lower(csvField(row, ['txhash', 'transactionhash', 'hash']));
      if (!/^0x[0-9a-f]{64}$/.test(hash)) { invalid++; continue; }
      const base = { hash, blockNumber: csvField(row, ['blockno', 'blocknumber', 'block']), timeStamp: csvTimestamp(row) };
      try {
        if (kind === 'txlist' || kind === 'txlistinternal') {
          const valueText = Number(String(row['valuein' + sym] || '0').replace(/,/g, '')) ? row['valuein' + sym] : (row['valueout' + sym] || '0');
          const from = lower(csvField(row, ['from', 'fromaddress']));
          const to = lower(kind === 'txlistinternal' ? csvField(row, ['txto', 'to', 'toaddress']) : csvField(row, ['to', 'toaddress']));
          const item = { ...base, from, to, value: unitsToBase(valueText, 18), isError: csvFailed(row) ? '1' : '0', contractAddress: lower(row.contractaddress || '') };
          if (kind === 'txlist') {
            item.gasUsed = unitsToBase(csvField(row, ['txnfee' + sym, 'txnfee', 'transactionfee', 'fee']) || '0', 18);
            item.gasPrice = '1';
            item.functionName = row.method || '';
          }
          out.push(item);
        } else {
          const contract = lower(csvField(row, ['contractaddress', 'tokencontractaddress', 'tokenaddress']));
          if (!/^0x[0-9a-f]{40}$/.test(contract)) { noContract++; continue; }
          const counter = `${hash}:${contract}`;
          seen[counter] = (seen[counter] || 0) + 1;
          const item = {
            ...base, from: lower(csvField(row, ['from', 'fromaddress'])), to: lower(csvField(row, ['to', 'toaddress'])),
            contractAddress: contract, tokenName: row.tokenname || '', tokenSymbol: row.tokensymbol || '',
            logIndex: `csv${seen[counter]}`
          };
          if (kind === 'tokentx') {
            const units = decimalToUnits(csvField(row, ['tokenvalue', 'quantity', 'value', 'tokenquantity', 'amount']));
            item.value = units.digits; item.tokenDecimal = String(units.decimals);
          } else {
            item.tokenID = csvField(row, ['tokenid', 'tokenidnumber', 'nfttokenid']);
            if (kind === 'token1155tx') item.tokenValue = String(Number(csvField(row, ['tokenvalue', 'quantity', 'value', 'tokenquantity', 'amount']).replace(/,/g, '')) || 0);
          }
          out.push(item);
        }
      } catch { invalid++; }
    }
    return { kind, label: CSV_KINDS[kind], rows: out, nativeSymbol, invalid, noContract, total: rows.length, headers };
  }
  // The wallet is the address that appears in (nearly) every row.
  function guessCsvWallet(parsedFiles) {
    const counts = {}; let total = 0;
    for (const file of parsedFiles) for (const row of file.rows || []) {
      total++;
      for (const address of new Set([row.from, row.to])) if (/^0x[0-9a-f]{40}$/.test(address || '')) counts[address] = (counts[address] || 0) + 1;
    }
    const [address, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] || [];
    return address && count >= total * 0.6 ? address : '';
  }
  // Explorer exports name the wallet in the file name: export-0x…csv, export-token-0x…csv, export-internal-tx-0x…csv.
  function walletFromFileName(name) {
    const match = String(name || '').match(/0x[0-9a-fA-F]{40}/);
    return match ? match[0].toLowerCase() : '';
  }
  // The wallet a file belongs to: from its name, otherwise the address in (nearly) every row.
  function csvFileWallet(file) {
    return walletFromFileName(file.name) || guessCsvWallet([file]);
  }
  function csvDatasets(parsedFiles) {
    const datasets = { txlist: [], txlistinternal: [], tokentx: [], tokennfttx: [], token1155tx: [] };
    for (const file of parsedFiles) if (file.kind) datasets[file.kind].push(...file.rows);
    return datasets;
  }
  // A movement matched across sources (CSV export vs API sync), ignoring event ids that CSV files lack.
  // A label may turn a Deposit into a Buy or a Withdrawal into a Sell: it is still the same movement.
  function movementKey(record) {
    const type = { Buy: 'Deposit', Reward: 'Deposit', Sell: 'Withdrawal' }[record.type] || record.type;
    return [lower(record.txHash), lower(record.tokenContract || record.asset), type, record.eventKind || '', record.qtyExact ?? record.qty, record.tokenId ?? ''].join('|');
  }

  return {
    NETWORKS, KNOWN_TOKENS, DATASETS,
    networkByChain, parseAddressInput, toDecimalString, friendlyError,
    assetId, assetLabel, priceTicker, toUnits, unitsText, qtyUnits, feeUnits, likelyFakeRecords,
    callEtherscan, fetchDataset, fetchHistory, normalizeHistory,
    softwareBalances, compareBalances, diagnose, projectAfterFixes, residualCauses,
    fakeTokenCandidates, isOfficialContract, walletSentHashes, assetKey, belongsToWallet,
    CSV_KINDS, parseExplorerCsv, detectExplorerCsv, decimalToUnits, unitsToBase, guessCsvWallet, csvDatasets, movementKey,
    walletFromFileName, csvFileWallet
  };
});
