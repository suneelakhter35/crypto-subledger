// Labels, opening / closing balances and net cash flow. No page code here, so it can be tested on its own.
(function (root, factory) {
  const flows = factory();
  if (typeof module === 'object' && module.exports) module.exports = flows;
  else root.TxFlows = flows;
})(typeof globalThis === 'object' ? globalThis : this, function () {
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
  function needsLabel(tx) { return !tx.spam && !tx.nft && !labelOf(tx) && labelsFor(tx).length > 0; }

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

  const clean = value => Math.abs(value) < 1e-12 ? 0 : Number(value.toPrecision(15));

  // from / to: 'YYYY-MM-DD' or ''. unitPrice(tx) and feePrice(tx) give the recorded price or null.
  // balancePrice(asset, 'opening' | 'closing') gives { price, ... } or null.
  function summarize(transactions, { from = '', to = '', asset = '', unitPrice, feePrice, balancePrice }) {
    const coins = new Map();
    const coin = name => {
      const key = String(name || '').trim().toUpperCase();
      if (!coins.has(key)) coins.set(key, { asset: key, opening: 0, in: 0, out: 0, fee: 0, closing: 0 });
      return coins.get(key);
    };
    const wanted = name => !asset || String(name || '').trim().toUpperCase() === asset;
    let received = 0, spent = 0, fees = 0, unpriced = 0, count = 0;
    for (const tx of transactions) {
      const date = String(tx.date || '');
      if (tx.spam || tx.nft || (to && date > to)) continue;
      const before = Boolean(from) && date < from, side = sideOf(tx), qty = number(tx.qty);
      if (wanted(tx.asset)) {
        if (!before) count++;
        if (side && qty) {
          const item = coin(tx.asset);
          if (before) item.opening += side === 'in' ? qty : -qty;
          else {
            item[side] += qty;
            const price = unitPrice(tx);
            if (price === null) unpriced++;
            else if (side === 'in') received += qty * price;
            else spent += qty * price;
          }
        }
      }
      const fee = separateFee(tx);
      if (fee && wanted(tx.feeAsset)) {
        const item = coin(tx.feeAsset);
        if (before) item.opening -= fee;
        else {
          item.fee += fee;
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
        const found = balancePrice(item.asset, key);
        item[`${key}Price`] = found;
        if (found) total += item[key] * found.price;
        else missing.push(item.asset);
      }
      return { total, missing };
    };
    for (const item of coins.values()) {
      item.closing = clean(item.opening + item.in - item.out - item.fee);
      for (const key of ['opening', 'in', 'out', 'fee']) item[key] = clean(item[key]);
    }
    return {
      count, received, spent, fees, net: received - spent - fees, unpriced,
      opening: value('opening'), closing: value('closing'),
      coins: [...coins.values()].filter(item => item.opening || item.in || item.out || item.fee).sort((a, b) => a.asset.localeCompare(b.asset))
    };
  }

  return { LABELS, sideOf, labelOf, labelsFor, needsLabel, labelChange, separateFee, summarize };
});
