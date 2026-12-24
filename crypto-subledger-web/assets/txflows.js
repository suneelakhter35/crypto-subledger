// Labels, opening / closing balances and net cash flow. No page code here, so it can be tested on its own.
(function (root, factory) {
  const flows = factory(typeof module === 'object' && module.exports ? require('./walletsync.js') : root.WalletSync);
  if (typeof module === 'object' && module.exports) module.exports = flows;
  else root.TxFlows = flows;
})(typeof globalThis === 'object' ? globalThis : this, function (WalletSync) {
  'use strict';

  // A label decides how a transaction is treated: `type` is what the accounting and tax code reads.
  const LABELS = [
    { id: 'buy', name: 'Buy', side: 'in', type: 'Buy', category: 'Trading' },
    { id: 'airdrop', name: 'Airdrop', side: 'in', type: 'Reward', category: 'Income' },
    { id: 'income', name: 'Income', side: 'in', type: 'Reward', category: 'Income' },
    { id: 'interest', name: 'Interest', side: 'in', type: 'Reward', category: 'Income' },
    { id: 'staking', name: 'Staking reward', side: 'in', type: 'Reward', category: 'Income' },
    { id: 'mining', name: 'Mining', side: 'in', type: 'Reward', category: 'Income' },
    { id: 'transfer-in', name: 'Transfer in', side: 'in', type: 'Deposit', category: 'Wallet movement' },
    { id: 'sell', name: 'Sell', side: 'out', type: 'Sell', category: 'Trading' },
    { id: 'payment', name: 'Payment', side: 'out', type: 'Sell', category: 'Operating expense' },
    { id: 'transfer-out', name: 'Transfer out', side: 'out', type: 'Withdrawal', category: 'Wallet movement' }
  ];
  const byId = new Map(LABELS.map(label => [label.id, label]));
  const IN = new Set(['Buy', 'Deposit', 'Reward']);
  const OUT = new Set(['Sell', 'Withdrawal', 'Fee']);
  const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

  // The one rule for what belongs in a total: not a fake token (confirmed by the user, or found by
  // WalletSync.likelyFakeRecords), and not an NFT, which has no coin quantity.
  let fakes = new Set();
  function setFakes(records) { fakes = records; }
  function isFake(tx) { return Boolean(tx.spam) || fakes.has(tx); }
  function counts(tx) { return !isFake(tx) && !tx.nft; }

  function sideOf(tx) { return IN.has(tx.type) ? 'in' : OUT.has(tx.type) ? 'out' : ''; }

  // The label of a transaction, or null when nobody has said what it is yet.
  function labelOf(tx) {
    const saved = byId.get(tx.label);
    if (saved && saved.type === tx.type) return saved;
    if (tx.type === 'Buy') return byId.get('buy');
    if (tx.type === 'Sell') return byId.get('sell');
    if (tx.type === 'Reward') return byId.get('income');
    if (tx.type === 'Fee') return { id: 'fee', name: 'Network fee', side: 'out', type: 'Fee', category: 'Operating expense' };
    return null;
  }

  // Labels never turn an incoming coin into an outgoing one, so a balance cannot change by labelling.
  // Only a record without a known direction (an unclear file row) may take either side.
  function labelsFor(tx) {
    if (tx.type === 'Fee') return [];
    const side = sideOf(tx);
    if (side) return LABELS.filter(label => label.side === side);
    return tx.txHash ? [] : LABELS;
  }
  function needsLabel(tx) { return counts(tx) && !labelOf(tx) && labelsFor(tx).length > 0; }

  // Bulk choice "transfer" fits both directions. An empty id removes the label again.
  function labelChange(tx, id) {
    const side = sideOf(tx), allowed = labelsFor(tx);
    if (!allowed.length) return null;
    if (id === '') return side ? { label: '', type: side === 'in' ? 'Deposit' : 'Withdrawal', category: 'Wallet movement' } : { label: '', type: tx.type, category: tx.category };
    const wanted = id === 'transfer' ? (side ? `transfer-${side}` : '') : id;
    const label = allowed.find(item => item.id === wanted);
    return label ? { label: label.id, type: label.type, category: label.category } : null;
  }

  // A coin fee that is not already inside the quantity (Bitcoin rows are net of their fee).
  function separateFee(tx) {
    return number(tx.fee) > 0 && tx.feeAsset && tx.type !== 'Fee' && /^(etherscan|file|exchange)-/.test(String(tx.source || '')) ? number(tx.fee) : 0;
  }

  // The number to show; the exact text is kept next to it. Leftovers of rounded file amounts count as zero.
  const shown = exact => Math.abs(Number(exact)) < 1e-12 ? 0 : Number(exact);

  // Coins held after the given transactions, fees included, added up exactly.
  function holdings(transactions, sourceOf = () => '') {
    const totals = new Map();
    const move = (id, units, tx) => {
      if (!id) return;
      if (!totals.has(id)) totals.set(id, { id, asset: WalletSync.assetLabel(id), units: 0n, activity: 0, sources: new Set() });
      const item = totals.get(id);
      item.units += units; item.activity++; item.sources.add(sourceOf(tx));
    };
    for (const tx of transactions) {
      if (!counts(tx)) continue;
      const side = sideOf(tx);
      if (side) move(WalletSync.assetId(tx), side === 'in' ? WalletSync.qtyUnits(tx) : -WalletSync.qtyUnits(tx), tx);
      if (separateFee(tx)) move(String(tx.feeAsset).trim().toUpperCase(), -WalletSync.feeUnits(tx), tx);
    }
    return [...totals.values()].map(({ units, ...item }) => ({ ...item, exact: WalletSync.unitsText(units), qty: shown(WalletSync.unitsText(units)), sources: [...item.sources] }));
  }

  // Oldest first. Within a day the clock decides, when every record of that day has a time; at the same moment
  // incoming coins come before outgoing ones.
  function chronological(transactions) {
    const timed = new Map();
    for (const tx of transactions) timed.set(tx.date, (timed.get(tx.date) ?? true) && Number.isFinite(Date.parse(tx.time)));
    const rank = tx => ({ in: 0, '': 1, out: 2 })[sideOf(tx)];
    return transactions.map((tx, index) => ({ tx, index })).sort((a, b) => {
      const day = String(a.tx.date || '').localeCompare(String(b.tx.date || ''));
      if (day || !timed.get(a.tx.date)) return day || a.index - b.index;
      return Date.parse(a.tx.time) - Date.parse(b.tx.time) || rank(a.tx) - rank(b.tx) || a.index - b.index;
    }).map(item => item.tx);
  }

  // A register like a bank statement: one line per movement, a coin fee on its own line, and the balance of
  // that line's coin after it. Its last balances equal the closing balances of summarize().
  function register(transactions, { from = '', to = '', asset = '' } = {}) {
    const balances = new Map(), opening = new Map(), lines = [];
    let skipped = 0;
    const move = (id, change, tx, kind) => {
      if (!id || !change || (asset && id !== asset)) return;
      const balance = (balances.get(id) || 0n) + change;
      balances.set(id, balance);
      if (from && String(tx.date || '') < from) { opening.set(id, balance); return; }
      lines.push({ tx, kind, id, asset: WalletSync.assetLabel(id), in: change > 0n ? WalletSync.unitsText(change) : '', out: change < 0n ? WalletSync.unitsText(-change) : '', balance: WalletSync.unitsText(balance) });
    };
    for (const tx of chronological(transactions)) {
      if ((to && String(tx.date || '') > to) || !counts(tx)) continue;
      const side = sideOf(tx), units = WalletSync.qtyUnits(tx), id = WalletSync.assetId(tx);
      if (side) move(id, side === 'in' ? units : -units, tx, 'movement');
      else if ((!asset || id === asset) && !(from && String(tx.date || '') < from)) skipped++;
      if (separateFee(tx)) move(String(tx.feeAsset).trim().toUpperCase(), -WalletSync.feeUnits(tx), tx, 'fee');
    }
    const list = map => [...map].map(([id, units]) => ({ id, asset: WalletSync.assetLabel(id), exact: WalletSync.unitsText(units) })).sort((a, b) => a.asset.localeCompare(b.asset));
    return { lines, skipped, opening: list(opening), closing: list(balances) };
  }

  // from / to: 'YYYY-MM-DD' or ''. unitPrice(tx) and feePrice(tx) give the recorded price or null.
  // balancePrice(asset, 'opening' | 'closing') gives { price, ... } or null.
  function summarize(transactions, { from = '', to = '', asset = '', unitPrice, feePrice, balancePrice }) {
    const coins = new Map();
    const coin = id => {
      if (!coins.has(id)) coins.set(id, { id, asset: WalletSync.assetLabel(id), opening: 0n, in: 0n, out: 0n, fee: 0n, closing: 0n });
      return coins.get(id);
    };
    const wanted = id => !asset || id === asset;
    let received = 0, spent = 0, fees = 0, unpriced = 0, count = 0, fake = 0;
    for (const tx of transactions) {
      const date = String(tx.date || '');
      if (to && date > to) continue;
      if (isFake(tx)) fake++;
      if (!counts(tx)) continue;
      const id = WalletSync.assetId(tx), units = WalletSync.qtyUnits(tx);
      const before = Boolean(from) && date < from, side = sideOf(tx), qty = number(tx.qty);
      if (wanted(id)) {
        if (!before) count++;
        if (side && qty) {
          const item = coin(id);
          if (before) item.opening += side === 'in' ? units : -units;
          else {
            item[side] += units;
            const price = unitPrice(tx);
            if (price === null) unpriced++;
            else if (side === 'in') received += qty * price;
            else spent += qty * price;
          }
        }
      }
      const fee = separateFee(tx), feeId = String(tx.feeAsset || '').trim().toUpperCase();
      if (fee && wanted(feeId)) {
        const item = coin(feeId), feeUnits = WalletSync.feeUnits(tx);
        if (before) item.opening -= feeUnits;
        else {
          item.fee += feeUnits;
          const price = feePrice(tx);
          if (price === null) unpriced++;
          else fees += fee * price;
        }
      }
    }
    const value = (key) => {
      let total = 0; const missing = [];
      for (const item of coins.values()) {
        if (item[key] === 0) continue;
        const found = balancePrice(item.id, key);
        item[`${key}Price`] = found;
        if (found) total += item[key] * found.price;
        else missing.push(item.asset);
      }
      return { total, missing };
    };
    for (const item of coins.values()) {
      item.closing = item.opening + item.in - item.out - item.fee;
      item.exact = {};
      for (const key of ['opening', 'in', 'out', 'fee', 'closing']) { item.exact[key] = WalletSync.unitsText(item[key]); item[key] = shown(item.exact[key]); }
    }
    return {
      count, fake, received, spent, fees, net: received - spent - fees, unpriced,
      opening: value('opening'), closing: value('closing'),
      coins: [...coins.values()].filter(item => item.opening || item.in || item.out || item.fee).sort((a, b) => a.asset.localeCompare(b.asset))
    };
  }

  return { LABELS, sideOf, labelOf, labelsFor, needsLabel, labelChange, separateFee, setFakes, isFake, counts, holdings, chronological, register, summarize };
});
