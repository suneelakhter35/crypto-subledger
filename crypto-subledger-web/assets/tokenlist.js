// The token directory: which contract is which token, on every network the software reads, and the largest coins.
// The data comes with the software (tokenlist-data.js), so no wallet or token is ever sent anywhere to look it up.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./tokenlist-data.js'));
  else root.TokenList = factory(root.TokenListData);
})(typeof globalThis === 'object' ? globalThis : this, function (data) {
  'use strict';

  const SOURCES = { 1: 'ethereum', 8453: 'base', 42161: 'arbitrum-one', 10: 'optimistic-ethereum', 137: 'polygon-pos', 56: 'binance-smart-chain', 43114: 'avalanche', solana: 'solana' };
  const { date = '', coins: coinText = '', chains = {} } = data || {};
  const tables = new Map();
  let extra = { date: '', chains: {} }, coins = null;

  // Ethereum addresses are the same in any case; Solana addresses are not.
  const keyOf = (chain, contract) => chain === 'solana' ? String(contract || '').trim() : String(contract || '').trim().toLowerCase().replace(/^0x/, '');
  function table(chain) {
    const key = String(chain);
    if (!tables.has(key)) {
      const rows = new Map();
      for (const text of [extra.chains[key], chains[key]]) for (const row of text ? text.split(';') : []) rows.set(row.slice(0, row.indexOf(' ')), row);
      tables.set(key, rows);
    }
    return tables.get(key);
  }
  // ticker: the Binance symbol, only for a contract of the very coin that Binance trades.
  function find(chain, contract) {
    const row = table(chain).get(keyOf(String(chain), contract));
    if (!row) return null;
    const [, symbol, ticker = ''] = row.split(' ');
    return { symbol: symbol.toUpperCase(), ticker };
  }
  function coinTable() {
    if (!coins) {
      coins = new Map();
      coinText.split(';').filter(Boolean).forEach((row, index) => {
        const [symbol, name, traded] = row.split('|');
        if (!coins.has(symbol)) coins.set(symbol, []);
        coins.get(symbol).push({ symbol, name, rank: index + 1, traded: Boolean(traded) });
      });
    }
    return coins;
  }
  const symbols = new Map();
  function hasSymbol(chain, symbol) {
    const key = String(chain);
    if (!symbols.has(key)) symbols.set(key, new Set([...table(key).values()].map(row => row.split(' ')[1].toUpperCase())));
    return symbols.get(key).has(String(symbol || '').trim().toUpperCase());
  }
  const coinsNamed = symbol => coinTable().get(String(symbol || '').trim().toUpperCase()) || [];

  // Every network that has this contract or symbol.
  function search(text) {
    const words = String(text || '').trim(), symbol = words.toUpperCase(), found = [];
    if (!words) return { coins: [], tokens: [] };
    for (const chain of Object.keys(SOURCES)) {
      const key = keyOf(chain, words), rows = table(chain);
      if (rows.has(key)) found.push({ chain, contract: chain === 'solana' ? key : `0x${key}`, ...find(chain, words) });
      else if (words.length <= 30) for (const row of rows.values()) {
        const [contract, name, ticker = ''] = row.split(' ');
        if (name.toUpperCase() === symbol) found.push({ chain, contract: chain === 'solana' ? contract : `0x${contract}`, symbol: name.toUpperCase(), ticker });
      }
    }
    return { coins: coinsNamed(words), tokens: found.sort((a, b) => Boolean(b.ticker) - Boolean(a.ticker)) };
  }

  // Tokens of a downloaded list that the list of this version does not have yet, in the same short form.
  function additions(chain, tokens) {
    const own = new Set((chains[chain] || '').split(';').map(row => row.slice(0, row.indexOf(' ')))), rows = new Map();
    for (const token of Array.isArray(tokens) ? tokens : []) {
      const address = String(token?.address || '').trim(), symbol = String(token?.symbol || '').replace(/[\s;|]+/g, '').slice(0, 60);
      if (!symbol || !(chain === 'solana' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : /^0x[0-9a-fA-F]{40}$/).test(address)) continue;
      const key = keyOf(chain, address);
      if (!own.has(key)) rows.set(key, `${key} ${symbol}`);
    }
    return [...rows.values()].join(';');
  }
  // saved: { date, chains } from an earlier update, or nothing.
  function setExtra(saved) {
    if (!saved?.chains && !extra.date) return;
    const next = saved && typeof saved.chains === 'object' && saved.chains ? { date: String(saved.date || ''), chains: saved.chains } : { date: '', chains: {} };
    if (next.chains === extra.chains) return;
    extra = next;
    tables.clear();
    symbols.clear();
  }
  const count = () => Object.keys(SOURCES).reduce((sum, chain) => sum + table(chain).size, 0);

  return { SOURCES, find, hasSymbol, coinsNamed, search, additions, setExtra, count, date: () => extra.date > date ? extra.date : date };
});
