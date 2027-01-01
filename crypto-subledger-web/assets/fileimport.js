// Reads exchange and hand-made CSV files into transactions. No DOM and no storage here,
// so everything can be tested with node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./tokenlist.js'));
  else root.FileImport = factory(root.TokenList);
})(typeof self !== 'undefined' ? self : this, function (TokenList) {
  'use strict';

  const FIAT = ['USD', 'EUR', 'GBP', 'AUD', 'CAD', 'PKR', 'JPY', 'CHF', 'INR', 'AED', 'SGD', 'HKD', 'TRY', 'BRL', 'NZD'];
  const STABLE = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI'];

  const TEMPLATES = [
    { id: 'standard', label: 'Imported wallet template', hint: 'The template you can download in the next step and fill in yourself.' },
    { id: 'coinbase', label: 'Coinbase', hint: 'Coinbase transaction history CSV.' },
    { id: 'binance', label: 'Binance', hint: 'Binance transaction (statement) or trade history CSV.' },
    { id: 'kraken-ledgers', label: 'Kraken Spot Ledgers', hint: 'Kraken Spot > Export > Ledgers CSV.' },
    { id: 'kraken-trades', label: 'Kraken Spot Trades', hint: 'Kraken Spot > Export > Trades CSV. Use Ledgers or Trades for a wallet, not both: they describe the same trades.' },
    { id: 'other', label: 'Another file (match the columns yourself)', hint: 'Any CSV with a date, a coin and an amount. You confirm which column is which.' }
  ];

  const FIELDS = [
    { id: 'date', label: 'Date (UTC)', required: true, names: ['dateutc', 'datetimeutc', 'timestamp', 'utctime', 'timeutc', 'time', 'datetime', 'date', 'createdat', 'createtime', 'transactiondate', 'completedat', 'tradetime', 'dategmt'] },
    { id: 'type', label: 'Type', names: ['transactiontype', 'operation', 'type', 'side', 'direction', 'action', 'category'] },
    { id: 'asset', label: 'Coin', names: ['coin', 'asset', 'token', 'cryptocurrency', 'cryptoasset', 'currency', 'ticker', 'symbol', 'tokensymbol'] },
    { id: 'contract', label: 'Token contract or mint', names: ['tokencontractaddress', 'tokencontract', 'contractaddress', 'tokenaddress', 'mintaddress', 'mint', 'contract'] },
    { id: 'pair', label: 'Trading pair (if there is no coin)', names: ['pair', 'market', 'tradingpair', 'spotpairs', 'contracts'] },
    { id: 'qty', label: 'Amount', required: true, names: ['quantitytransacted', 'executed', 'executedqty', 'filledqty', 'filledquantity', 'quantity', 'qty', 'amount', 'change', 'vol', 'volume', 'size'] },
    { id: 'price', label: 'Price per coin', names: ['priceattransaction', 'spotpriceattransaction', 'unitprice', 'price', 'filledprice', 'avgprice', 'averageprice', 'rate'] },
    { id: 'total', label: 'Total value', names: ['subtotal', 'cost', 'total', 'filledvalue', 'grossvalue'] },
    { id: 'priceCurrency', label: 'Price currency', names: ['pricecurrency', 'spotpricecurrency', 'quotecurrency', 'subtotalcurrency'] },
    { id: 'fee', label: 'Fee', names: ['feesandorspread', 'feesandspread', 'transactionfee', 'tradingfee', 'networkfee', 'fees', 'fee', 'commission'] },
    { id: 'feeAsset', label: 'Fee coin', names: ['feecoin', 'feecurrency', 'feeasset', 'commissionasset'] },
    { id: 'hash', label: 'Transaction ID', names: ['txhash', 'transactionhash', 'transactionid', 'txid', 'tradeid', 'refid', 'hash', 'id'] },
    { id: 'from', label: 'Address from', names: ['addressfrom', 'fromaddress', 'addressform', 'sourceaddress', 'from', 'sender'] },
    { id: 'to', label: 'Address to', names: ['addressto', 'toaddress', 'destinationaddress', 'to', 'recipient', 'address'] },
    { id: 'status', label: 'Status', names: ['status', 'state'] },
    { id: 'note', label: 'Note', names: ['notes', 'note', 'remark', 'description', 'details', 'memo'] }
  ];

  const STANDARD_HEADERS = ['Date (UTC)', 'Coin', 'Type', 'Amount', 'Price', 'Price Currency', 'Transaction Fee', 'Fee Coin', 'Address From', 'Address To', 'Transaction ID', 'Status', 'Note'];
  const STANDARD_EXAMPLES = [
    ['2026-01-15 10:30:00', 'ETH', 'Deposit', '1.5', '', '', '', '', '0xSender', '0xYourWallet', 'your-transaction-id', 'Example', 'Rows with the status Example are never imported'],
    ['2026-01-20 08:00:00', 'BTC', 'Buy', '0.01', '42000', 'USD', '1.20', 'USD', '', '', '', 'Example', 'Type can be Buy, Sell, Deposit, Withdrawal, Reward, Transfer or Fee']
  ];
  const templateCsv = () => [STANDARD_HEADERS, ...STANDARD_EXAMPLES].map(row => row.map(cell => `"${cell}"`).join(',')).join('\r\n') + '\r\n';

  const normalizeHeader = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function splitRows(text, delimiter) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
      else if (c === delimiter) { row.push(cell.trim()); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell.trim());
        rows.push(row);
        row = []; cell = '';
      } else cell += c;
    }
    row.push(cell.trim());
    rows.push(row);
    return rows.filter(item => item.some(Boolean));
  }

  const knownHeader = new Set(FIELDS.flatMap(field => field.names));

  // Finds the header row (some exports start with a few lines of account details).
  function parseTable(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    if (/^PK\u0003\u0004/.test(clean) || clean.includes('\u0000')) throw Error('This is an Excel file. In Excel choose File > Save As > CSV, then upload the CSV.');
    let best = null;
    for (const delimiter of [',', ';', '\t']) {
      const rows = splitRows(clean, delimiter);
      rows.slice(0, 15).forEach((row, index) => {
        const score = row.filter(cell => knownHeader.has(normalizeHeader(cell))).length;
        if (!best || score > best.score) best = { score, rows, index, delimiter };
      });
    }
    if (best && best.score < 2) {
      // No header we know: take the first row and let the person match the columns.
      const widest = [',', ';', '\t'].map(delimiter => ({ delimiter, rows: splitRows(clean, delimiter) })).sort((a, b) => (b.rows[0] || []).length - (a.rows[0] || []).length)[0];
      best = { ...widest, index: 0 };
    }
    if (!best || best.rows.length - best.index < 2) throw Error('This file has no transaction rows.');
    const headers = best.rows[best.index].map((header, index) => header || `Column ${index + 1}`);
    if (headers.length < 2) throw Error('This file has only one column, so it cannot be read as a CSV.');
    return { headers, rows: best.rows.slice(best.index + 1), delimiter: best.delimiter };
  }

  function guessMapping(table) {
    const headers = table.headers.map(normalizeHeader), mapping = {}, used = new Set();
    for (const field of FIELDS) {
      mapping[field.id] = -1;
      for (const name of field.names) {
        const index = headers.findIndex((header, at) => header === name && !used.has(at));
        if (index >= 0) { mapping[field.id] = index; used.add(index); break; }
      }
    }
    // A "Symbol" column can hold coins (BTC) or pairs (BTCUSDT).
    if (mapping.pair < 0 && mapping.asset >= 0 && ['symbol', 'ticker'].includes(headers[mapping.asset])) {
      const values = table.rows.slice(0, 50).map(row => row[mapping.asset]).filter(Boolean);
      if (values.length && values.every(value => value.length >= 6 && parsePair(value))) { mapping.pair = mapping.asset; mapping.asset = -1; }
    }
    return mapping;
  }

  function parseNumber(value, decimalComma) {
    let raw = String(value ?? '').trim().replace(/^\((.*)\)$/, '-$1').replace(/\u2212/g, '-').replace(/[$€£\s]/g, '');
    if (decimalComma && !/,\d{3}(,|\.)/.test(raw)) raw = raw.replace(/\./g, '').replace(',', '.');
    else raw = raw.replace(/,/g, '');
    const match = raw.match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
    return match ? Number(match[0]) : NaN;
  }
  // "0.5BNB" keeps its coin.
  const suffixCoin = value => { const match = String(value || '').trim().match(/^[+-]?[\d.,]+\s*([A-Za-z][A-Za-z0-9]{1,9})$/); return match ? match[1].toUpperCase() : ''; };

  function krakenCoin(value) {
    const coin = String(value || '').trim().toUpperCase().replace(/\.[A-Z]$/, '').replace(/(?<=[A-Z])\d{2}$/, '');
    return { XXBT: 'BTC', XBT: 'BTC', XETH: 'ETH', XXDG: 'DOGE', XDG: 'DOGE', XXRP: 'XRP', XXLM: 'XLM', XLTC: 'LTC', XETC: 'ETC', XXMR: 'XMR', XZEC: 'ZEC', ZUSD: 'USD', ZEUR: 'EUR', ZGBP: 'GBP', ZCAD: 'CAD', ZAUD: 'AUD', ZJPY: 'JPY', ETH2: 'ETH' }[coin] || coin;
  }

  function parsePair(value) {
    const text = String(value || '').trim().toUpperCase();
    const parts = text.split(/[\/_\-\s]/).filter(Boolean);
    if (parts.length === 2) return { base: krakenCoin(parts[0]), quote: krakenCoin(parts[1]) };
    if (parts.length !== 1) return null;
    // Kraken's long codes: XXBTZUSD, XETHXXBT.
    if (/^X[A-Z]{3}[ZX][A-Z]{3}$/.test(text)) return { base: krakenCoin(text.slice(0, 4)), quote: krakenCoin(text.slice(4)) };
    const quote = [...STABLE.slice().sort((a, b) => b.length - a.length), ...FIAT, 'XBT', 'BTC', 'ETH', 'BNB'].find(item => text.endsWith(item) && text.length > item.length + 1);
    return quote ? { base: krakenCoin(text.slice(0, -quote.length)), quote: krakenCoin(quote) } : null;
  }

  const pad = n => String(n).padStart(2, '0');
  function utc(y, m, d, h = 0, mi = 0, s = 0, offsetMinutes = 0) {
    if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCMonth() !== m - 1) return null;
    const date = new Date(Date.UTC(y, m - 1, d, h, mi, s) - offsetMinutes * 60000);
    return { date: `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`, time: date.toISOString() };
  }
  const SLASHED = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?)?/i;

  // Dates without a time zone are UTC, as every template says. The browser's own time zone
  // is never used: it would move transactions near midnight to another day.
  function parseDate(value, order = 'mdy') {
    const text = String(value || '').trim();
    if (/^\d{10}$/.test(text) || /^\d{13}$/.test(text)) {
      const date = new Date(Number(text) * (text.length === 10 ? 1000 : 1));
      return { date: date.toISOString().slice(0, 10), time: date.toISOString() };
    }
    let match = text.match(/^(\d{4}|\d{2})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(?:(Z|UTC|GMT)|([+-])(\d{2}):?(\d{2}))?$/i)
      || text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (match) {
      const year = match[1].length === 2 ? 2000 + Number(match[1]) : Number(match[1]);
      const offset = match[8] ? (match[8] === '-' ? -1 : 1) * (Number(match[9]) * 60 + Number(match[10])) : 0;
      return utc(year, +match[2], +match[3], +(match[4] || 0), +(match[5] || 0), +(match[6] || 0), offset);
    }
    match = text.match(SLASHED);
    if (match) {
      const [day, month] = order === 'dmy' ? [+match[1], +match[2]] : [+match[2], +match[1]];
      let hour = +(match[4] || 0);
      if (match[7]) hour = hour % 12 + (/pm/i.test(match[7]) ? 12 : 0);
      return utc(+match[3], month, day, hour, +(match[5] || 0), +(match[6] || 0));
    }
    if (/^\d{5}(\.\d+)?$/.test(text)) { // Excel day number
      const date = new Date(Math.round((Number(text) - 25569) * 86400) * 1000);
      return { date: date.toISOString().slice(0, 10), time: date.toISOString() };
    }
    if (/[a-z]{3}/i.test(text) && /\d{4}/.test(text)) {
      const zoned = /(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text} UTC`;
      const date = new Date(zoned);
      if (!Number.isNaN(date.getTime())) return { date: date.toISOString().slice(0, 10), time: date.toISOString() };
    }
    return null;
  }

  // 'dmy' or 'mdy' when the file proves it, 'ambiguous' when 03/04/2026 could be either.
  function detectDateOrder(table, mapping) {
    let slashed = false, dmy = false, mdy = false;
    for (const row of table.rows) {
      const match = String(row[mapping.date] || '').trim().match(SLASHED);
      if (!match) continue;
      slashed = true;
      if (+match[1] > 12) dmy = true;
      if (+match[2] > 12) mdy = true;
    }
    if (!slashed) return 'none';
    if (dmy !== mdy) return dmy ? 'dmy' : 'mdy';
    return 'ambiguous';
  }

  // Returns the ledger type. `sign` is -1/1 when the file marks outgoing amounts with a minus, else 0.
  function classify(text, sign) {
    const type = String(text || '').toLowerCase();
    const bySign = sign < 0 ? 'Withdrawal' : 'Deposit';
    const is = pattern => pattern.test(type);
    if (is(/\bfees?\b|\bcommission\b|\bgas\b/) && !is(/rebate|referral/)) return sign > 0 ? 'Deposit' : 'Fee';
    if (is(/^transfer\b|subscri|redempt|redeem|unstak|allocat|migrat/) && sign) return bySign;
    if (is(/reward|staking|airdrop|mining|interest|\bearn|cashback|distribution|dividend|income|referral|rebate|bonus/)) return sign < 0 ? 'Withdrawal' : 'Reward';
    if (is(/\bbuy\b|bought|purchase/)) return sign < 0 ? 'Withdrawal' : 'Buy';
    if (is(/\bsell\b|\bsold\b|\bsale\b/)) return sign > 0 ? 'Deposit' : 'Sell';
    if (is(/^trade\b/) && sign) return sign > 0 ? 'Buy' : 'Sell';
    if (sign) return bySign;
    if (is(/withdraw|\bsend\b|\bsent\b|outgoing|\bdebit\b|\bout\b|payment|\bspen[dt]\b/)) return 'Withdrawal';
    if (is(/deposit|receiv|incoming|\bcredit\b|\bin\b/)) return 'Deposit';
    return 'Transfer';
  }

  const BAD_STATUS = /fail|cancel|reject|declin|expired|error|pending|processing|example/i;

  function mapRows(table, mapping, options = {}) {
    const { template = 'other', defaultAsset = '', currency = 'USD', dateOrder = 'mdy' } = options;
    const kraken = template.startsWith('kraken');
    const headers = table.headers.map(normalizeHeader);
    const at = (row, id) => mapping[id] >= 0 ? String(row[mapping[id]] ?? '').trim() : '';
    const decimalComma = table.delimiter === ';' && table.rows.some(row => /^-?\d+,\d+$/.test(at(row, 'qty'))) && !table.rows.some(row => /^-?\d+\.\d+$/.test(at(row, 'qty')));
    const number = value => parseNumber(value, decimalComma);
    const signed = table.rows.some(row => number(at(row, 'qty')) < 0);
    const subtype = headers.indexOf('subtype'), txid = headers.indexOf('txid');
    const coin = value => kraken ? krakenCoin(value) : String(value || '').trim().toUpperCase();
    const money = value => STABLE.includes(value) ? 'USD' : value;
    const records = [], skipped = [];
    let unclear = 0;

    table.rows.forEach((row, index) => {
      const skip = reason => skipped.push({ row: index + 1, reason });
      if (BAD_STATUS.test(at(row, 'status'))) return skip('Not completed (status)');
      if (template === 'kraken-ledgers' && txid >= 0 && !row[txid]) return skip('Kraken pending copy of another row');
      const when = parseDate(at(row, 'date'), dateOrder);
      if (!when) return skip('Date could not be read');
      const rawQty = number(at(row, 'qty'));
      if (!Number.isFinite(rawQty)) return skip('Amount could not be read');
      if (rawQty === 0) return skip('Amount is zero');
      const pair = mapping.pair >= 0 ? parsePair(at(row, 'pair')) : null;
      const asset = coin(at(row, 'asset')) || pair?.base || suffixCoin(at(row, 'qty')) || String(defaultAsset || '').toUpperCase();
      if (!asset) return skip('Coin is missing');
      if (FIAT.includes(asset)) return skip('Cash row (not crypto)');

      const typeText = [at(row, 'type'), kraken && subtype >= 0 ? row[subtype] : ''].filter(Boolean).join(' ');
      const type = classify(typeText, signed ? Math.sign(rawQty) : 0);
      if (type === 'Transfer') unclear++;
      const qty = Math.abs(rawQty);

      const quote = pair && !at(row, 'asset') ? pair.quote : coin(at(row, 'priceCurrency')) || currency;
      let unit = Math.abs(number(at(row, 'price')));
      const total = Math.abs(number(at(row, 'total')));
      if (!(unit > 0) && total > 0) unit = total / qty;
      if (!Number.isFinite(unit)) unit = 0;
      const priced = unit > 0 && money(quote) === currency;

      const notes = [typeText && typeText.toLowerCase() !== type.toLowerCase() ? typeText : '', at(row, 'note'), unit > 0 && !priced ? `price in ${quote} was not used` : ''].filter(Boolean).join('; ');
      const record = { date: when.date, time: when.time, asset, type, qty, price: priced ? unit : 0, priceCurrency: currency, fee: 0, from: at(row, 'from'), to: at(row, 'to'), txHash: at(row, 'hash'), notes };
      if (priced) record.priceSource = 'Imported file';
      // The contract says which token this is, whatever the file calls it.
      const contract = at(row, 'contract');
      if (/^0x[0-9a-f]{40}$/i.test(contract) && !/^0x0{40}$/.test(contract)) {
        record.tokenContract = contract.toLowerCase();
        const chain = Object.keys(TokenList.SOURCES).find(id => id !== 'solana' && TokenList.find(id, contract));
        if (chain) record.chainId = Number(chain);
      } else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(contract)) record.tokenMint = contract;

      const fee = Math.abs(number(at(row, 'fee')));
      let quoteFee = 0;
      const quoteIsCoin = Boolean(pair) && !FIAT.includes(quote) && unit > 0 && (type === 'Buy' || type === 'Sell');
      if (fee > 0) {
        const feeCoin = coin(at(row, 'feeAsset')) || suffixCoin(at(row, 'fee')) || (pair ? quote : template === 'coinbase' ? quote : asset);
        record.fee = fee;
        if (feeCoin === asset) record.feeAsset = feeCoin;
        else if (FIAT.includes(feeCoin) || STABLE.includes(feeCoin)) record.feeCurrency = money(feeCoin);
        else record.feeAsset = feeCoin;
        if (quoteIsCoin && feeCoin === quote && record.feeCurrency) quoteFee = fee;
      }
      records.push(record);
      // Trading BTC/USDT also moves USDT: book the other side so balances stay right.
      if (quoteIsCoin) {
        const moved = qty * unit + (type === 'Buy' ? quoteFee : -quoteFee);
        if (moved > 0) records.push({ date: when.date, time: when.time, asset: quote, type: type === 'Buy' ? 'Withdrawal' : 'Deposit', qty: Number(moved.toPrecision(15)), price: 0, priceCurrency: currency, fee: 0, from: '', to: '', txHash: record.txHash, notes: type === 'Buy' ? `Paid for ${asset}` : `Received for ${asset}`, side: 'quote' });
      }
    });
    return { records, skipped, unclear, signed };
  }

  const movement = tx => `${tx.date}|${String(tx.asset).toUpperCase()}|${Number(tx.qty)}`;

  // Gives each record a key that is the same in every file that contains it, and drops the
  // ones this wallet already has (also those booked by the older importer, without such keys).
  function newRecords(records, existing, accountId) {
    const keys = new Set(existing.map(tx => String(tx.sourceKey || '')));
    const older = new Map();
    for (const tx of existing) if (!String(tx.sourceKey || '').startsWith('file:')) older.set(movement(tx), (older.get(movement(tx)) || 0) + 1);
    const seen = {}, fresh = [];
    let already = 0;
    for (const record of records) {
      const base = `file:${accountId}:${String(record.txHash || '').toLowerCase()}:${record.time}:${record.asset}:${record.type}:${record.qty}${record.side ? ':' + record.side : ''}`;
      seen[base] = (seen[base] || 0) + 1;
      const sourceKey = `${base}:${seen[base]}`, same = movement(record);
      if (keys.has(sourceKey)) { already++; continue; }
      if (older.get(same) > 0) { older.set(same, older.get(same) - 1); already++; continue; }
      const { side, ...clean } = record;
      fresh.push({ ...clean, sourceKey });
    }
    return { fresh, already };
  }

  return { TEMPLATES, FIELDS, FIAT, STABLE, STANDARD_HEADERS, templateCsv, parseTable, guessMapping, parseNumber, parsePair, parseDate, detectDateOrder, classify, mapRows, newRecords };
});
