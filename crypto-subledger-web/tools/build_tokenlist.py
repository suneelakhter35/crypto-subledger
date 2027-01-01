"""Builds assets/tokenlist-data.js from public CoinGecko, Uniswap and Binance data.

Usage: python tools/build_tokenlist.py DOWNLOAD_FOLDER
The folder holds, as downloaded:
  cg-<platform>.json  https://tokens.coingecko.com/<platform>/all.json
  uniswap.json        https://tokens.uniswap.org
  list.json           https://api.coingecko.com/api/v3/coins/list?include_platform=true
  mk-<page>.json      https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&per_page=250&page=<1-8>
  bprice.json         https://data-api.binance.vision/api/v3/ticker/price
Download the last two at about the same time: a coin is matched to Binance by its symbol and its price.
"""
import json, os, re, sys

PLATFORMS = {'ethereum': 1, 'base': 8453, 'arbitrum-one': 42161, 'optimistic-ethereum': 10,
             'polygon-pos': 137, 'binance-smart-chain': 56, 'avalanche': 43114, 'solana': 'solana'}
folder = sys.argv[1]
load = lambda name: json.load(open(os.path.join(folder, name), encoding='utf-8'))
clean = lambda text: re.sub(r'[\s|;`\\]+', ' ', str(text or '')).strip()

markets = [coin for page in range(1, 9) for coin in load(f'mk-{page}.json')]
prices = {item['symbol']: float(item['price']) for item in load('bprice.json')}

# Coins traded on Binance. The price has to agree too, because different coins share a symbol.
# Binance quotes 1000SATS and 1MBABYDOGE per 1,000 or 1,000,000 coins: their symbols never match here.
ticker, taken = {}, set()
for coin in markets:
    base = coin['symbol'].upper()
    price = prices.get(base + 'USDT') or prices.get(base + 'USDC') or (1 if base == 'USDT' else 0)
    if base in taken or not price or not coin['current_price']: continue
    if abs(coin['current_price'] / price - 1) <= 0.04:
        ticker[coin['id']] = base
        taken.add(base)

by_contract = {}
for coin in load('list.json'):
    for platform, address in coin['platforms'].items():
        if platform in PLATFORMS and address: by_contract[(platform, address.lower())] = coin['id']

# Uniswap's own list adds bridged tokens, and says which contract on another network each one stands for.
coin_at = lambda chain, address: next((by_contract[(name, address.lower())] for name, number in PLATFORMS.items()
                                       if str(number) == str(chain) and (name, address.lower()) in by_contract), None)
uniswap = {}
for token in load('uniswap.json')['tokens']:
    bridges = (token.get('extensions') or {}).get('bridgeInfo') or {}
    coin = coin_at(token['chainId'], token['address']) or next(filter(None, (coin_at(chain, item.get('tokenAddress') or '') for chain, item in bridges.items())), None)
    uniswap.setdefault(token['chainId'], []).append((token['address'].lower(), clean(token['symbol']).replace(' ', ''), ticker.get(coin, '')))

chains, dates = {}, []
for platform, chain in PLATFORMS.items():
    source = load(f'cg-{platform}.json')
    dates.append(source['timestamp'][:10])
    rows = {}
    for token in source['tokens']:
        address, symbol = token['address'].strip(), clean(token['symbol']).replace(' ', '')
        if chain == 'solana':
            if not re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', address): continue
        else:
            address = address.lower()
            if not re.fullmatch(r'0x[0-9a-f]{40}', address): continue
            address = address[2:]
        if not symbol: continue
        known = ticker.get(by_contract.get((platform, token['address'].strip().lower())), '')
        rows[address] = f"{address} {symbol}{' ' + known if known else ''}"
    for address, symbol, known in uniswap.get(chain, []):
        if re.fullmatch(r'0x[0-9a-f]{40}', address) and symbol: rows.setdefault(address[2:], f"{address[2:]} {symbol}{' ' + known if known else ''}")
    chains[chain] = ';'.join(rows[key] for key in sorted(rows))

# Large coins, largest first: symbol|name|traded on Binance.
coins = [f"{clean(c['symbol']).upper()}|{clean(c['name'])}|{'1' if c['id'] in ticker else ''}" for c in markets]
with open(os.path.join(os.path.dirname(__file__), '..', 'assets', 'tokenlist-data.js'), 'w', encoding='utf-8', newline='\n') as out:
    out.write('// Made by tools/build_tokenlist.py; do not edit. Token data by CoinGecko (coingecko.com) and Uniswap (tokens.uniswap.org).\n')
    out.write('(function(root,data){if(typeof module===\'object\'&&module.exports)module.exports=data;else root.TokenListData=data})(typeof globalThis===\'object\'?globalThis:this,')
    json.dump({'date': min(dates), 'coins': ';'.join(coins), 'chains': chains}, out, ensure_ascii=False, separators=(',', ':'))
    out.write(');\n')
print({chain: text.count(';') + 1 for chain, text in chains.items()}, 'on Binance', len(ticker), 'coins', len(coins))
