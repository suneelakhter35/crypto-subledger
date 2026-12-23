// Wallets page, the opened wallet, Add Wallet, the 3-step file import and the Import / Export page.
// Loaded before app.js; everything here runs only after app.js has started the page.
const walletView={tab:'wallet',search:''};
const IMPORT_ORIGINS=[['','Manually'],['Coinbase','Coinbase'],['Binance','Binance'],['Kraken','Kraken'],['Bybit','Bybit'],['HashKey','HashKey'],['Fireblocks','Fireblocks'],['Blink','Blink']];
const ORIGIN_TEMPLATE={Coinbase:'coinbase',Binance:'binance',Kraken:'kraken-ledgers',Bybit:'other',HashKey:'other',Fireblocks:'other',Blink:'other'};
const COMMON_COINS=[['BTC','Bitcoin'],['ETH','Ethereum'],['USDT','Tether'],['USDC','USD Coin'],['BNB','BNB'],['SOL','Solana'],['XRP','XRP'],['ADA','Cardano'],['DOGE','Dogecoin'],['TRX','TRON'],['POL','Polygon'],['DOT','Polkadot'],['AVAX','Avalanche'],['LINK','Chainlink'],['LTC','Litecoin'],['TON','Toncoin'],['ATOM','Cosmos'],['OM','MANTRA'],['UNI','Uniswap'],['XLM','Stellar']];
const plural=(n,word)=>`${Number(n).toLocaleString('en-US')} ${word}${Number(n)===1?'':'s'}`;
const nextWalletId=()=>Math.max(0,...db.wallets.map(wallet=>Number(wallet.id)||0))+1;
const isEvmWallet=wallet=>Boolean(wallet&&!isImportedWallet(wallet)&&evmNetworks.some(network=>network.id===wallet.network));

// Quantity per coin, fees included. NFTs and confirmed fake tokens are left out.
function walletHoldings(rows){
  const totals=new Map();
  const move=(asset,change)=>{const key=String(asset||'').toUpperCase();if(key)totals.set(key,(totals.get(key)||0)+change)};
  for(const tx of rows){
    if(tx.spam||tx.nft)continue;
    const direction=flowDirection(tx);
    move(tx.asset,direction==='in'?numeric(tx.qty):direction==='out'?-numeric(tx.qty):0);
    if(TxFlows.separateFee(tx))move(tx.feeAsset,-TxFlows.separateFee(tx));
  }
  return [...totals].map(([asset,qty])=>({asset,qty:Math.abs(qty)<1e-12?0:Number(qty.toPrecision(15))}));
}

// The wallet behind a list entry. Entries that only have transactions get a temporary one.
function walletOfChoice(choice){
  if(!choice)return null;
  if(choice.wallet)return choice.wallet;
  const at=choice.key.indexOf(':'),network=choice.key.slice(0,at),rest=choice.key.slice(at+1);
  if(choice.kind==='imported')return/^(exchange|imported):/.test(choice.key)?{name:choice.name,accountId:choice.key,token:'',origin:choice.detail,unsaved:true}:null;
  if(choice.kind!=='wallet'||network==='other')return null;
  const info=walletProfileNetwork({network});
  return info?{name:choice.name,network,address:choice.title||rest,token:info.nativeAsset,tokenAddress:'',decimals:18,unsaved:true}:null;
}
const walletSyncOf=wallet=>isEvmWallet(wallet)?syncRecord(syncId(evmNetworks.find(item=>item.id===wallet.network).chainId,wallet.address)):null;
function lastWalletSync(wallet){
  if(!wallet)return'';
  const sync=walletSyncOf(wallet),dates=[sync?.lastSyncedAt,sync?.csvImportedAt,wallet.lastSyncedAt,wallet.lastImportedAt].filter(Boolean).sort();
  return dates.length?new Date(dates.pop()).toLocaleString():'';
}
function markWalletSynced(key){const wallet=db.wallets.find(item=>walletProfileKey(item)===walletKeyCase(key));if(wallet)wallet.lastSyncedAt=new Date().toISOString()}
function openWallet(key){
  const hash=`#wallet=${encodeURIComponent(key)}`;
  if(page!=='wallets'){location.href=`wallets.html${hash}`;return}
  if(location.hash===hash)render();else location.hash=hash;
}
function openedWalletKey(){
  const match=location.hash.match(/^#wallet=(.+)$/);
  try{return match?decodeURIComponent(match[1]):''}catch(error){return''}
}
window.addEventListener('hashchange',()=>{if(page==='wallets'){render();window.scrollTo(0,0)}});

/* ---------- Dialog ---------- */
function flowDialog(html,label){
  document.getElementById('flowDialog')?.remove();
  document.body.insertAdjacentHTML('beforeend',`<dialog id="flowDialog" class="flow-dialog" aria-label="${esc(label)}">${html}</dialog>`);
  const dialog=document.getElementById('flowDialog');
  dialog.addEventListener('close',()=>dialog.remove());
  dialog.showModal();
  return dialog;
}
const closeFlowDialog=()=>document.getElementById('flowDialog')?.close();
const flowHead=title=>`<div class="flow-head"><h2>${esc(title)}</h2><button type="button" class="flow-close" aria-label="Close" onclick="closeFlowDialog()">×</button></div>`;

/* ---------- Add wallet ---------- */
const addState={kind:'wallet',origin:'',then:null};
function addWallet(kind='wallet',then=null){
  Object.assign(addState,{kind,origin:'',then});
  flowDialog(`${flowHead('Add wallet')}<div id="addWalletBody"></div>`,'Add wallet');
  renderAddWallet();
}
function renderAddWallet(){
  const blockchain=addState.kind==='wallet';
  const tab=(kind,label)=>`<button type="button" class="${addState.kind===kind?'active':''}" aria-pressed="${addState.kind===kind}" onclick="addState.kind='${kind}';renderAddWallet()">${label}</button>`;
  const networks=[...evmNetworks,{id:'bitcoin',name:'Bitcoin',nativeAsset:'BTC'},{id:'solana',name:'Solana',nativeAsset:'SOL'}];
  const row=(id,label,input)=>`<div class="flow-row"><label for="${id}">${label}</label><div>${input}</div></div>`;
  const common=`${row('newWalletName','Wallet name',`<input id="newWalletName" maxlength="80" autocomplete="off" placeholder="${blockchain?'e.g. Main wallet':'e.g. Binance spot, Cash book, Client A'}">`)}${row('newWalletDescription','Description',`<input id="newWalletDescription" maxlength="200" autocomplete="off" placeholder="Optional">`)}`;
  document.getElementById('addWalletBody').innerHTML=`<div class="flow-tabs">${tab('wallet','Blockchain wallet')}${tab('imported','Imported wallet')}</div>
  <form id="addWalletForm" novalidate>${blockchain?`<p class="small">A wallet with a public address. Its transactions are synced from the blockchain.</p>
    <div class="flow-tiles"><button type="button" class="active" aria-pressed="true">Add manually</button><button type="button" onclick="addressFromMetaMask()">Use MetaMask address</button></div>
    ${row('newWalletNetwork','Network',`<select id="newWalletNetwork">${networks.map(network=>`<option value="${esc(network.id)}">${esc(network.name)} (${esc(network.nativeAsset)})</option>`).join('')}</select>`)}
    ${row('newWalletAddress','Wallet address',`<input id="newWalletAddress" autocomplete="off" spellcheck="false" placeholder="Public address, or an Etherscan address link">`)}${common}`
  :`<p class="small">A wallet or exchange account you fill from files or by hand. Choose where it comes from.</p>
    <div class="flow-tiles">${IMPORT_ORIGINS.map(([value,label])=>`<button type="button" class="${addState.origin===value?'active':''}" aria-pressed="${addState.origin===value}" data-origin="${value}">${label}</button>`).join('')}</div>
    ${row('newWalletCoin','Wallet type',`<input id="newWalletCoin" list="coinList" maxlength="20" autocomplete="off" placeholder="Search or type a coin, e.g. ETH"><datalist id="coinList">${COMMON_COINS.map(([coin,name])=>`<option value="${coin}">${name}</option>`).join('')}</datalist><small>The main coin. It is used when a file has no coin column; the wallet can hold other coins too.</small>`)}${common}`}
    <p id="addWalletError" class="sync-message error" role="alert"></p>
    <div class="flow-actions"><button type="button" class="btn alt" onclick="closeFlowDialog()">Cancel</button><button class="btn" type="submit">Add</button></div></form>`;
  document.getElementById('addWalletForm').onsubmit=event=>{event.preventDefault();saveNewWallet()};
  document.querySelectorAll('[data-origin]').forEach(button=>button.onclick=()=>{
    addState.origin=button.dataset.origin;
    document.querySelectorAll('[data-origin]').forEach(item=>{const on=item===button;item.classList.toggle('active',on);item.setAttribute('aria-pressed',on)});
    const name=document.getElementById('newWalletName');
    if(!name.value||IMPORT_ORIGINS.some(([value])=>value&&value===name.value))name.value=addState.origin;
  });
  const address=document.getElementById('newWalletAddress');
  if(address)address.addEventListener('input',()=>{
    const value=address.value.trim(),select=document.getElementById('newWalletNetwork'),parsed=WalletSync.parseAddressInput(value);
    if(parsed.network)select.value=parsed.network.id;
    else if(/^bc1/i.test(value))select.value='bitcoin';
  });
}
function addWalletError(html){document.getElementById('addWalletError').innerHTML=html}
async function addressFromMetaMask(){
  if(!window.ethereum?.request){addWalletError('MetaMask was not found in this browser. Install it, or paste your public address below.');return}
  try{
    // Reads the public address only. Nothing is signed.
    const [address]=await window.ethereum.request({method:'eth_requestAccounts'});
    const chainId=Number(await window.ethereum.request({method:'eth_chainId'})),network=evmNetworks.find(item=>item.chainId===chainId);
    document.getElementById('newWalletAddress').value=address||'';
    if(network)document.getElementById('newWalletNetwork').value=network.id;
    addWalletError('');
  }catch(error){addWalletError(`MetaMask did not share an address: ${esc(error.message||'request declined')}`)}
}
function saveNewWallet(){
  const value=id=>String(document.getElementById(id)?.value||'').trim();
  const name=value('newWalletName'),description=value('newWalletDescription');
  let wallet;
  if(addState.kind==='wallet'){
    const network=value('newWalletNetwork'),info=walletProfileNetwork({network});
    let address=value('newWalletAddress');
    if(isEvmWallet({network})){address=WalletSync.parseAddressInput(address).address||'';if(!/^0x[a-fA-F0-9]{40}$/.test(address)){addWalletError('Enter a public wallet address: 0x followed by 40 characters.');return}}
    else if(network==='bitcoin'&&!/^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(address)){addWalletError('Enter a public Bitcoin address, for example one starting with bc1.');return}
    else if(network==='solana'&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)){addWalletError('Enter a public Solana address.');return}
    wallet={id:nextWalletId(),name:name||`${info.name} ${shortAddress(address)}`,description,token:info.nativeAsset,network,address,tokenAddress:'',decimals:18};
    const same=db.wallets.find(item=>walletProfileKey(item)===walletProfileKey(wallet)&&!item.tokenAddress);
    if(same){addWalletError(`You already have this wallet: <b>${esc(same.name)}</b>. <button type="button" class="link" onclick="closeFlowDialog();openWallet(${esc(JSON.stringify(walletProfileKey(same)))})">Open it</button>`);return}
  }else{
    if(!name){addWalletError('Give the wallet a name.');document.getElementById('newWalletName').focus();return}
    const typed=value('newWalletCoin'),coin=(COMMON_COINS.find(([,label])=>label.toLowerCase()===typed.toLowerCase())?.[0]||typed).toUpperCase();
    if(!/^[A-Z0-9$#.]{1,20}$/.test(coin)){addWalletError('Choose the wallet type: a coin such as ETH or BTC.');document.getElementById('newWalletCoin').focus();return}
    if(db.wallets.some(item=>isImportedWallet(item)&&item.name.toLowerCase()===name.toLowerCase())){addWalletError('You already have an imported wallet with this name.');return}
    // The account id is never reused, so a new wallet can never pick up a deleted wallet's transactions.
    wallet={id:nextWalletId(),name,description,token:coin,network:'',address:'',tokenAddress:'',decimals:18,origin:addState.origin||'Manual',accountId:`imported:${Date.now().toString(36)}${Math.random().toString(36).slice(2,6)}`};
  }
  db.wallets.push(wallet);save();
  const key=walletProfileKey(wallet),then=addState.then;
  closeFlowDialog();
  if(then)then(key);else openWallet(key);
}
function editWallet(key){
  const wallet=walletOfChoice(walletChoices().find(choice=>choice.key===key));if(!wallet)return;
  flowDialog(`${flowHead('Edit wallet')}<form id="editWalletForm"><div class="flow-row"><label for="editWalletName">Wallet name</label><div><input id="editWalletName" required maxlength="80" value="${esc(wallet.name)}"></div></div><div class="flow-row"><label for="editWalletDescription">Description</label><div><input id="editWalletDescription" maxlength="200" value="${esc(wallet.description||'')}" placeholder="Optional"></div></div><div class="flow-actions"><button type="button" class="btn alt" onclick="closeFlowDialog()">Cancel</button><button class="btn" type="submit">Save</button></div></form>`,'Edit wallet');
  document.getElementById('editWalletForm').onsubmit=event=>{
    event.preventDefault();
    const name=document.getElementById('editWalletName').value.trim();if(!name)return;
    wallet.description=document.getElementById('editWalletDescription').value.trim();
    if(isImportedWallet(wallet))for(const tx of walletProfileTransactions(wallet))if(tx.accountId===wallet.accountId)tx.wallet=name;
    wallet.name=name;
    if(wallet.unsaved){delete wallet.unsaved;db.wallets.push({...wallet,id:nextWalletId(),description:wallet.description})}
    save();closeFlowDialog();render();
  };
}

/* ---------- Wallets page ---------- */
function wallets(){
  const choices=walletChoices().filter(choice=>choice.kind!=='none'),key=openedWalletKey();
  const opened=key&&choices.find(choice=>choice.key===key);
  if(opened){walletDetail(opened);return}
  const linkedTab=location.hash.match(/^#tab=(wallet|imported)$/)?.[1];
  if(linkedTab&&walletView.linked!==linkedTab){walletView.tab=linkedTab;walletView.linked=linkedTab}
  const byWallet=new Map(choices.map(choice=>[choice.key,[]])),keyOf=walletKeyFinder();
  for(const tx of db.transactions)byWallet.get(keyOf(tx))?.push(tx);
  const tab=(kind,label)=>`<button type="button" class="${walletView.tab===kind?'active':''}" aria-pressed="${walletView.tab===kind}" onclick="walletView.tab='${kind}';render()">${label} <span>${choices.filter(choice=>choice.kind===kind).length}</span></button>`;
  const blockchain=walletView.tab==='wallet',shown=choices.filter(choice=>choice.kind===walletView.tab);
  const rows=shown.map(choice=>{
    const wallet=walletOfChoice(choice),holdings=walletHoldings(byWallet.get(choice.key)).filter(item=>item.qty!==0);
    const token=wallet?.token||holdings[0]?.asset||'',main=holdings.find(item=>item.asset===token),others=holdings.filter(item=>item.asset!==token).length;
    const attribute=esc(JSON.stringify(choice.key));
    return `<tr data-search="${esc([choice.name,choice.detail,choice.title,wallet?.description,token].join(' ').toLowerCase())}"><td><button type="button" class="wallet-link" onclick="openWallet(${attribute})">${esc(choice.name)}</button><small class="wallet-profile-meta">${esc(wallet?.description||'')}</small></td><td>${esc(blockchain?walletProfileNetwork(wallet||{})?.name||choice.detail:wallet?.origin||choice.detail)}</td>${blockchain?`<td title="${esc(choice.title)}">${esc(shortAddress(choice.title))}</td>`:''}<td>${choice.count.toLocaleString('en-US')}</td><td>${token?`${quantity(main?.qty||0)} ${esc(token)}`:'—'}${others?`<small class="wallet-profile-meta">+ ${plural(others,'other coin')}</small>`:''}</td><td>${esc(lastWalletSync(wallet).split(',')[0]||'Never')}</td><td><div class="table-actions"><button type="button" class="btn" onclick="openWallet(${attribute})">Open</button></div></td></tr>`;
  }).join('');
  const columns=blockchain?['WALLET','NETWORK','PUBLIC ADDRESS','TRANSACTIONS','BALANCE','LAST SYNC','ACTION']:['WALLET','SOURCE','TRANSACTIONS','BALANCE','LAST IMPORT','ACTION'];
  shell('Wallets',`${walletPageBar('',`${plural(choices.length,'wallet')} · choose one to open it`)}<section class="card"><div class="head"><div><h2>Your wallets</h2><div class="small">Open a wallet to see its transactions and ${blockchain?'sync it from the blockchain':'import files into it'}.</div></div></div>
  <div class="wallet-tabs">${tab('wallet','Blockchain wallets')}${tab('imported','Imported wallets')}</div>
  <div class="wallet-toolbar"><input id="walletListSearch" type="search" placeholder="Search wallets" aria-label="Search wallets" value="${esc(walletView.search)}"><button type="button" class="btn" onclick="addWallet('${walletView.tab}')">+ Add wallet</button><button type="button" class="btn alt" onclick="openFileImport()">Import file</button></div>
  <div class="tablewrap"><table><thead><tr>${columns.map(column=>`<th>${column}</th>`).join('')}</tr></thead><tbody id="walletListRows" class="wallet-list">${rows||`<tr><td colspan="${columns.length}" class="empty-state">${blockchain?'No blockchain wallets yet. Add one with its public address, then open it and press Sync.':'No imported wallets yet. Add one for an exchange account or a manual record, then import a file into it.'}</td></tr>`}</tbody></table></div>
  <p class="small">Balance is the total of the transactions saved in this software. Use public addresses only: never enter a seed phrase or private key.</p></section>`);
  const search=document.getElementById('walletListSearch');
  const filter=()=>{walletView.search=search.value;const words=search.value.trim().toLowerCase();document.querySelectorAll('#walletListRows tr[data-search]').forEach(row=>{row.hidden=!row.dataset.search.includes(words)})};
  search.addEventListener('input',filter);filter();
}
function walletPageBar(key,meta='',title='',actions=''){
  const choices=walletChoices().filter(choice=>choice.kind!=='none');
  return choices.length?walletBarHtml({choices,selected:key,all:'All wallets',onchange:"this.value?openWallet(this.value):location.hash='list'",meta,title,actions}):'';
}
function walletDetail(choice){
  const wallet=walletOfChoice(choice),all=transactionsOfWallet(db.transactions,choice),attribute=esc(JSON.stringify(choice.key));
  const evm=isEvmWallet(wallet),imported=choice.kind==='imported',sync=evm?walletSyncOf(wallet):null,network=wallet&&!imported?walletProfileNetwork(wallet):null;
  walletView.tab=choice.kind;
  if(sync)syncState.selected=sync.id;
  const link=evm?`${network.explorer}/address/${wallet.address}`:wallet?.network==='bitcoin'?`https://mempool.space/address/${wallet.address}`:wallet?.network==='solana'?`https://solscan.io/account/${wallet.address}`:'';
  const dataset=sync?.datasetCounts?WalletSync.DATASETS.filter(item=>item.action in sync.datasetCounts).map(item=>`<li class="done"><span>${esc(item.label)}</span><b>${sync.datasetCounts[item.action]}</b></li>`).join(''):'';
  let action='';
  if(evm)action=`<section class="card section">${syncStepHead(1,'Sync transactions',`Reads the full ${esc(network.name)} history of this wallet and adds what is missing. Syncing again never books anything twice.`)}
    <div class="wallet-sync-form"><div class="field"><label for="syncKey">Etherscan API key</label><input id="syncKey" type="password" autocomplete="off" placeholder="${syncState.key?'Key held for this page':'Paste your API key'}"><span class="small">${syncState.key?'Key held in memory for this page. <button type="button" class="link" onclick="forgetSyncKey()">Forget key</button>':'Not saved. Free from etherscan.io, and it works for every network here.'}</span></div><button type="button" class="btn sync-busy-disable" onclick="syncOpenedWallet(${attribute})">Sync transactions</button></div>
    <p id="syncMessage" class="sync-message" aria-live="polite"></p><ul id="syncProgress" class="sync-progress">${dataset}</ul><p class="small">No API key? Download the CSV files from the block explorer and use <button type="button" class="link" onclick="openFileImport(${attribute})">Import file</button> instead.</p></section>`;
  else if(network)action=`<section class="card section"><div class="section-heading"><div><h2>Sync transactions</h2><p class="small">Reads this wallet's history from a public ${esc(network.name)} service. No API key is needed. Syncing again never books anything twice.</p></div><button type="button" class="btn sync-busy-disable" onclick="syncOpenedWallet(${attribute})">Sync transactions</button></div><p id="walletSyncStatus" class="sync-message" aria-live="polite"></p></section>`;
  else if(wallet)action=`<section class="card section"><div class="section-heading"><div><h2>Get transactions into this wallet</h2><p class="small">Import a file, as often as you like: rows already here are skipped. You can also add single transactions by hand.</p></div><div class="row"><button type="button" class="btn" onclick="openFileImport(${attribute})">Import file</button>${wallet.unsaved?'':`<button type="button" class="btn alt" onclick="add(db.wallets.find(item=>Number(item.id)===${Number(wallet.id)}))">+ Add transaction</button>`}</div></div>
    ${wallet.unsaved?'':all.length?`<p class="small">Have a public address for it? Add it as a <button type="button" class="link" onclick="addWallet('wallet')">blockchain wallet</button> to sync. That is a separate wallet, so the same transactions are not counted twice here.</p>`:`<p class="small">Does it have a public address? <button type="button" class="link" onclick="linkWalletAddress(${attribute})">Add the address</button> to sync its transactions from the blockchain.</p>`}</section>`;
  const holdings=walletHoldings(all).filter(item=>item.qty!==0).sort((a,b)=>a.asset.localeCompare(b.asset)),id=Number(wallet?.id),snapshot=wallet&&walletApiBalanceSnapshot(wallet);
  const holdingsCard=evm&&sync?syncStepsHtml(sync):evm?'':`<section class="card section"><div class="section-heading"><div><h2>Balances</h2><p class="small">Totals of the transactions in this wallet.</p></div>${network&&!wallet.unsaved?`<div class="row"><span class="small">On-chain: <b id="wallet-api-${id}">${snapshot?`${quantity(snapshot.balance)} ${esc(wallet.token)}`:'not checked'}</b> <span id="wallet-api-status-${id}" aria-live="polite"></span></span><button type="button" class="btn alt" onclick="checkWalletApiBalance(${id})">Check on-chain</button></div>`:''}</div><div class="tablewrap"><table><thead><tr><th>COIN</th><th>SOFTWARE BALANCE</th></tr></thead><tbody>${holdings.map(item=>`<tr><td><b>${esc(item.asset)}</b></td><td class="${item.qty<0?'negative-amount':''}">${quantity(item.qty)}${item.qty<0?'<small class="wallet-profile-meta">Below zero: earlier transactions are missing</small>':''}</td></tr>`).join('')||'<tr><td colspan="2" class="empty-state">No balance yet.</td></tr>'}</tbody></table></div></section>`;
  const assets=[...new Set(all.map(tx=>String(tx.asset||'').toUpperCase()))].sort(),types=[...new Set(all.map(tx=>String(tx.type||'')))].sort();
  const about=[link?`<a href="${esc(link)}" target="_blank" rel="noopener">${esc(shortAddress(wallet.address))}</a>`:'',plural(all.length,'transaction'),`Last ${imported?'import':'sync'}: ${esc(lastWalletSync(wallet).split(',')[0]||'never')}`,all.length?`<button type="button" class="link" onclick="document.getElementById('walletActivity').scrollIntoView({behavior:'smooth'})">See ↓</button>`:''].filter(Boolean).join(' · ');
  shell('Wallets',`${walletPageBar(choice.key,about,[wallet?.description,wallet?.address,lastWalletSync(wallet)].filter(Boolean).join(' · '),`${evm?`<button type="button" class="btn alt" onclick="openFileImport(${attribute})">Import file</button>`:''}${wallet?`<button type="button" class="btn alt" onclick="editWallet(${attribute})">Edit</button>`:''}${wallet&&!wallet.unsaved?`<button type="button" class="btn warn" onclick="removeWalletProfile(${id})">Delete</button>`:''}`)}
  ${action}${holdingsCard}
  <section class="card section" id="walletActivity"><div class="head"><div><h2>Transactions of ${esc(choice.name)}</h2><p id="walletActivitySummary" class="small" aria-live="polite"></p></div></div>
  <div id="flowBar" class="flow-summary"></div>
  <div class="filter-grid"><label>Search<input id="walletSearch" placeholder="Coin, date, transaction ID"></label><label>Asset<select id="walletAsset"><option value="">All assets</option>${assets.map(asset=>`<option>${esc(asset)}</option>`).join('')}</select></label><label>Type<select id="walletType"><option value="">All types</option>${types.map(type=>`<option>${esc(type)}</option>`).join('')}</select></label><label>From date<input id="walletFrom" type="date"></label><label>To date<input id="walletTo" type="date"></label></div>
  ${labelToolbarHtml()}<label class="only-unlabelled"><input id="walletUnlabelled" type="checkbox"> Show only unlabelled transactions</label>
  <div id="walletActivityTable"></div></section>`);
  const field=name=>document.getElementById(name),selection=labelSelection('walletActivityTable'),update=()=>{
    const words=field('walletSearch').value.trim().toLowerCase(),asset=field('walletAsset').value,type=field('walletType').value,from=field('walletFrom').value,to=field('walletTo').value;
    const rows=all.filter(tx=>(!field('walletUnlabelled').checked||TxFlows.needsLabel(tx))&&(!words||[tx.asset,tx.type,tx.date,tx.txHash,tx.from,tx.to,tx.notes].join(' ').toLowerCase().includes(words))&&(!asset||String(tx.asset||'').toUpperCase()===asset)&&(!type||tx.type===type)&&(!from||String(tx.date||'')>=from)&&(!to||String(tx.date||'')<=to)).sort((a,b)=>String(b.time||b.date).localeCompare(String(a.time||a.date)));
    replaceTable(field('walletActivityTable'),table(rows,true));selection.show(rows);
    showFlowBar({name:choice.name,rows:all,from,to,asset,refresh:update});
    field('walletActivitySummary').textContent=`Showing ${rows.length.toLocaleString('en-US')} of ${plural(all.length,'transaction')}.`;
  };
  selection.onChange(update);
  ['walletSearch','walletAsset','walletType','walletFrom','walletTo','walletUnlabelled'].forEach(name=>field(name).addEventListener('input',update));
  update();
  if(syncState.busy)document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=true);
}
async function syncOpenedWallet(key){
  if(syncState.busy)return;
  const wallet=walletOfChoice(walletChoices().find(choice=>choice.key===key));if(!wallet)return;
  if(isEvmWallet(wallet)){
    if(!takeSyncKey()){setSyncMessage('Paste your Etherscan API key first. It stays in memory only while this page is open.','error');document.getElementById('syncKey')?.focus();return}
    await runWalletSync(wallet.address,evmNetworks.find(item=>item.id===wallet.network).chainId);
    return;
  }
  syncState.busy=true;document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=true);
  try{await(wallet.network==='bitcoin'?syncBitcoinAddress:syncSolanaAddress)(wallet.address,'walletSyncStatus')}
  finally{syncState.busy=false;document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=false)}
}
// Turns an empty imported wallet into a blockchain wallet with the same name.
function linkWalletAddress(key){
  const wallet=db.wallets.find(item=>walletProfileKey(item)===key);if(!wallet||walletProfileTransactions(wallet).length)return;
  addWallet('wallet',newKey=>{db.wallets=db.wallets.filter(item=>item!==wallet);save();openWallet(newKey)});
  document.getElementById('newWalletName').value=wallet.name;
  document.getElementById('newWalletDescription').value=wallet.description||'';
}

/* ---------- File import: 1 choose a wallet, 2 upload, 3 confirm ---------- */
const EXPLORER={id:'explorer',label:'Blockchain explorer export',hint:'CSV files from Etherscan, BscScan, Basescan, Arbiscan, Polygonscan or Snowscan.'};
const NATIVE_CHAIN={BNB:56,POL:137,MATIC:137,AVAX:43114};
let fileImport={};
function openFileImport(key=''){
  const wallet=walletOfChoice(walletChoices().find(choice=>choice.key===key));
  const template=!wallet?'':isImportedWallet(wallet)?ORIGIN_TEMPLATE[wallet.origin]||'standard':'explorer';
  fileImport={step:1,template,key:wallet?key:'',files:[],table:null,fileName:'',mapping:{},order:'none',newName:'',newChain:1,error:'',done:''};
  flowDialog(`${flowHead('Import a file')}<div id="fileImportBody"></div>`,'Import a file');
  renderFileImport();
}
const importChoices=()=>walletChoices().filter(choice=>{const wallet=walletOfChoice(choice);return wallet&&(fileImport.template==='explorer'?isEvmWallet(wallet):isImportedWallet(wallet))});
const importChoice=()=>walletChoices().find(choice=>choice.key===fileImport.key)||null;
function setImport(values){Object.assign(fileImport,{error:''},values);renderFileImport()}
function renderFileImport(){
  const body=document.getElementById('fileImportBody');if(!body)return;
  const focused=body.contains(document.activeElement)?document.activeElement.id:'';
  const steps=['Choose a wallet','Upload file',fileImport.template==='explorer'?'Confirm':'Confirm columns'];
  const stepper=`<ol class="flow-steps">${steps.map((label,index)=>{const n=index+1,done=fileImport.step>n||fileImport.done;return`<li class="${done?'done':fileImport.step===n?'active':''}" ${fileImport.step===n&&!fileImport.done?'aria-current="step"':''}><b>${done?'✓':n}</b><span>${label}</span></li>`}).join('')}</ol>`;
  const error=fileImport.error?`<p class="sync-message error" role="alert">${fileImport.error}</p>`:'';
  if(fileImport.done){body.innerHTML=`${stepper}<div class="sync-message ok">${fileImport.done}</div><p id="fileImportPrices" class="small" aria-live="polite"></p><div class="flow-actions"><button type="button" class="btn alt" onclick="openFileImport()">Import another file</button><button type="button" class="btn" onclick="closeFlowDialog();openWallet(fileImport.key)">Open wallet</button></div>`;return}
  body.innerHTML=`${stepper}${fileImport.step===1?importStepWallet():fileImport.step===2?importStepUpload():fileImport.template==='explorer'?importStepExplorer():importStepColumns()}${error}<div class="flow-actions">${fileImport.step===1?'<button type="button" class="btn alt" onclick="closeFlowDialog()">Cancel</button>':'<button type="button" class="btn alt" onclick="setImport({step:fileImport.step-1})">Back</button>'}${importNextButton()}</div>`;
  if(focused)document.getElementById(focused)?.focus({preventScroll:true});
  const drop=document.getElementById('fileDrop');
  if(drop){
    ['dragenter','dragover'].forEach(type=>drop.addEventListener(type,event=>{event.preventDefault();drop.classList.add('over')}));
    drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
    drop.addEventListener('drop',event=>{event.preventDefault();readImportFiles([...event.dataTransfer.files])});
    document.getElementById('importFileInput').onchange=event=>readImportFiles([...event.target.files]);
  }
}
function importNextButton(){
  if(fileImport.step===1)return`<button type="button" class="btn" ${fileImport.template&&fileImport.key?'':'disabled'} onclick="setImport({step:2})">Next</button>`;
  if(fileImport.step===2)return`<button type="button" class="btn" ${fileImport.template==='explorer'?usableExplorerFiles().length?'':'disabled':fileImport.table?'':'disabled'} onclick="setImport({step:3})">Next</button>`;
  if(fileImport.template==='explorer')return`<button type="button" class="btn" onclick="importExplorerFiles()">Import</button>`;
  const ready=importPreview();
  return`<button type="button" class="btn" ${ready.records?.length?'':'disabled'} onclick="importMappedFile()">Import${ready.records?.length?` ${plural(ready.records.length,'transaction')}`:''}</button>`;
}
function importStepWallet(){
  const templates=[...FileImport.TEMPLATES.slice(0,1),EXPLORER,...FileImport.TEMPLATES.slice(1)],chosen=templates.find(item=>item.id===fileImport.template),choices=chosen?importChoices():[];
  if(fileImport.key&&fileImport.key!=='auto'&&!choices.some(choice=>choice.key===fileImport.key))fileImport.key='';
  if(fileImport.key==='auto'&&fileImport.template!=='explorer')fileImport.key='';
  if(!fileImport.key&&fileImport.template==='explorer')fileImport.key='auto';
  return `<div class="flow-field"><label for="importTemplate">Template</label><select id="importTemplate" onchange="setImport({template:this.value,files:[],table:null})"><option value="" ${chosen?'':'selected'} disabled>Where does the file come from?</option>${templates.map(item=>`<option value="${item.id}" ${item.id===fileImport.template?'selected':''}>${esc(item.label)}</option>`).join('')}</select>${chosen?`<small>${esc(chosen.hint)}</small>`:''}</div>
  <div class="flow-field"><label for="importWallet">Wallet</label><select id="importWallet" ${chosen?'':'disabled'} onchange="this.value==='new'?newImportWallet():setImport({key:this.value})"><option value="" ${fileImport.key?'':'selected'} disabled>${chosen?'Choose a wallet':'Choose a template first'}</option>${fileImport.template==='explorer'?`<option value="auto" ${fileImport.key==='auto'?'selected':''}>Find the wallet from the files</option>`:''}${choices.map(choice=>`<option value="${esc(choice.key)}" ${choice.key===fileImport.key?'selected':''}>${esc(choice.name)} · ${esc(choice.detail)} · ${plural(choice.count,'transaction')}</option>`).join('')}<option value="new">+ Create a new wallet</option></select><small>${fileImport.template==='explorer'?'Explorer files belong to a blockchain wallet.':chosen?'Exchange and hand-made files belong to an imported wallet.':''}</small></div>`;
}
function newImportWallet(){
  const {template}=fileImport;
  addWallet(template==='explorer'?'wallet':'imported',key=>{openFileImport(key);setImport({template,key});render()});
  const origin=Object.entries(ORIGIN_TEMPLATE).find(([,id])=>id!=='other'&&(id===template||template==='kraken-trades'&&id==='kraken-ledgers'))?.[0];
  if(origin)document.querySelector(`[data-origin="${origin}"]`)?.click();
}
function importStepUpload(){
  const explorer=fileImport.template==='explorer';
  const intro=explorer?`<ol class="explorer-csv-steps small"><li>Open the wallet address on the block explorer.</li><li>On each tab you use (<b>Transactions</b>, <b>Internal Transactions</b>, <b>Token Transfers</b>, <b>NFT Transfers</b>) click <b>Download Page Data</b> or <b>CSV Export</b>, and pick the full date range.</li><li>Add all the files here, together or one after another.</li></ol>`
    :fileImport.template==='standard'?`<p class="small">Your file needs these columns. Date, Coin and Amount are required.</p><div class="template-columns">${FileImport.STANDARD_HEADERS.map(header=>`<span>${header}</span>`).join('')}</div><p class="small"><button type="button" class="link" onclick="downloadImportTemplate()">Download the CSV template</button> and fill it in with Excel or Google Sheets, then save it as CSV.</p>`
    :`<p class="small">${esc(FileImport.TEMPLATES.find(item=>item.id===fileImport.template)?.hint||'')} You check the columns in the next step.</p>`;
  const files=explorer?`<ul class="explorer-csv-files">${explorerRows()}</ul>${explorerNotes()}`:fileImport.table?`<ul class="explorer-csv-files"><li class="done"><span title="${esc(fileImport.fileName)}">${esc(fileImport.fileName)}</span><span>${plural(fileImport.table.headers.length,'column')}</span><b>${plural(fileImport.table.rows.length,'row')}</b><button type="button" class="link-button" onclick="setImport({table:null})">Remove</button></li></ul>`:'';
  return `${intro}<label class="file-drop" id="fileDrop"><b>Drag and drop ${explorer?'files':'a file'}</b><span>or <u>browse files</u></span><input id="importFileInput" type="file" accept=".csv,.txt,text/csv" ${explorer?'multiple':''}></label>${files}`;
}
function downloadImportTemplate(){const link=document.createElement('a');link.href=URL.createObjectURL(new Blob(['\uFEFF'+FileImport.templateCsv()],{type:'text/csv'}));link.download='apna-subledger-import-template.csv';link.click()}
async function readImportFiles(files){
  if(!files.length)return;
  if(fileImport.template==='explorer'){
    const list=[...fileImport.files];let error='';
    for(const file of files){
      let parsed;
      try{parsed=WalletSync.parseExplorerCsv(await file.text())}catch(problem){parsed={kind:null,label:'Could not read this file',rows:[]}}
      const entry={name:file.name,...parsed};entry.wallet=WalletSync.csvFileWallet(entry);
      if(!entry.kind)error=`${esc(file.name)} is not a block-explorer export. For an exchange or hand-made file, go back and choose another template.`;
      const at=list.findIndex(item=>item.name===entry.name);
      if(at>=0)list[at]=entry;else list.push(entry);
    }
    setImport({files:list,error});return;
  }
  try{
    const text=await files[0].text(),table=FileImport.parseTable(text);
    let explorerFile=null;try{explorerFile=WalletSync.parseExplorerCsv(text)}catch(problem){}
    if(explorerFile?.kind&&explorerFile.rows.length&&fileImport.template!=='standard'){setImport({table:null,error:'This is a block-explorer export. Go back and choose the template <b>Blockchain explorer export</b>, so that fees and tokens are read correctly.'});return}
    const mapping=FileImport.guessMapping(table);
    setImport({table,fileName:files[0].name,mapping,order:FileImport.detectDateOrder(table,mapping)});
  }catch(problem){setImport({table:null,error:esc(problem.message)})}
}

/* Explorer files */
// The address most of the files belong to, unless a wallet was chosen.
function explorerTargetAddress(){
  const wallet=walletOfChoice(importChoice());
  if(wallet)return wallet.address.toLowerCase();
  const votes={};for(const file of fileImport.files)if(file.wallet)votes[file.wallet]=(votes[file.wallet]||0)+1+(file.rows?.length||0)/1e6;
  return Object.keys(votes).sort((a,b)=>votes[b]-votes[a])[0]||'';
}
function usableExplorerFiles(){const address=explorerTargetAddress();return fileImport.files.filter(file=>file.kind&&(!file.wallet||file.wallet===address))}
function explorerRows(){
  const usable=usableExplorerFiles();
  return fileImport.files.map((file,index)=>{
    const good=usable.includes(file),other=file.kind&&!good;
    const note=other?`<small>Belongs to ${esc(shortAddress(file.wallet))}: it will be left out</small>`:file.noContract?`<small>${plural(file.noContract,'row')} without a token contract skipped</small>`:'';
    return `<li class="${good?'done':'bad'}"><span title="${esc(file.name)}">${esc(file.name)}</span><span>${esc(file.label)}${note}</span><b>${other?'Other wallet':!file.kind?'Skipped':file.total===0?'Empty':plural(file.rows.length,'row')}</b><button type="button" class="link-button" onclick="fileImport.files.splice(${index},1);setImport({})">Remove</button></li>`;
  }).join('');
}
function explorerNotes(){
  if(!fileImport.files.length)return'';
  const usable=usableExplorerFiles(),choice=importChoice();
  if(!usable.length){
    const file=fileImport.files.find(item=>item.kind);if(!file||!choice)return'';
    const match=importChoices().find(item=>String(walletOfChoice(item).address).toLowerCase()===file.wallet);
    return `<p class="sync-message warn">These files are not from <b>${esc(choice.name)}</b>. They belong to ${esc(match?match.name:shortAddress(file.wallet))}. <button type="button" class="link" onclick="setImport({key:${esc(JSON.stringify(match?match.key:'auto'))}})">${match?`Import into ${esc(match.name)}`:'Create a wallet for them'}</button></p>`;
  }
  const missing=['txlist','tokentx'].filter(kind=>!usable.some(file=>file.kind===kind)).map(kind=>WalletSync.CSV_KINDS[kind]);
  return missing.length?`<p class="sync-message warn">If the wallet has any, also add the <b>${missing.join('</b> and <b>')}</b> file, or balances will not be complete.</p>`:'';
}
// Where the files go: the chosen wallet, a saved wallet with their address, or a new one.
function explorerTarget(){
  const chosen=importChoice();if(chosen)return{choice:chosen,wallet:walletOfChoice(chosen)};
  const address=explorerTargetAddress(),symbol=usableExplorerFiles().map(file=>file.nativeSymbol).find(Boolean);
  const matches=importChoices().filter(choice=>String(walletOfChoice(choice).address).toLowerCase()===address);
  const match=symbol?matches.find(choice=>[symbol,symbol==='MATIC'?'POL':symbol].includes(walletProfileNetwork(walletOfChoice(choice)).nativeAsset)):matches[0];
  return match?{choice:match,wallet:walletOfChoice(match)}:{address,chainId:NATIVE_CHAIN[symbol]||0};
}
function importStepExplorer(){
  const target=explorerTarget();
  const list=`<ul class="explorer-csv-files">${explorerRows()}</ul>`;
  if(target.wallet)return `<p>Import into <b>${esc(target.choice.name)}</b><br><span class="small">${esc(target.wallet.address)} · ${esc(walletProfileNetwork(target.wallet).name)}</span></p>${list}`;
  if(target.chainId)fileImport.newChain=target.chainId;
  return `<p>These files are from a wallet you have not added yet:<br><b>${esc(target.address||'address not found in the files')}</b></p><div class="flow-field"><label for="importNewName">Name the new wallet</label><input id="importNewName" maxlength="80" autocomplete="off" placeholder="e.g. Main wallet" value="${esc(fileImport.newName)}" oninput="fileImport.newName=this.value"></div><div class="flow-field"><label for="importNewNetwork">Network</label><select id="importNewNetwork" onchange="fileImport.newChain=Number(this.value)">${evmNetworks.map(network=>`<option value="${network.chainId}" ${network.chainId===Number(fileImport.newChain)?'selected':''}>${esc(network.name)}</option>`).join('')}</select><small>Pick the network of the explorer you downloaded from.</small></div>${list}`;
}
async function importExplorerFiles(){
  const target=explorerTarget(),usable=usableExplorerFiles();
  const network=target.wallet?walletProfileNetwork(target.wallet):WalletSync.networkByChain(Number(fileImport.newChain)),address=target.wallet?.address||target.address,name=fileImport.newName.trim();
  if(!/^0x[a-fA-F0-9]{40}$/.test(address||'')){setImport({error:'The wallet address could not be found in these files. Go back, choose + Create a new wallet and enter the address.'});return}
  if(!target.wallet&&!name){setImport({error:'Give the new wallet a name.'});document.getElementById('importNewName')?.focus();return}
  const symbol=usable.map(file=>file.nativeSymbol).find(Boolean);
  if(symbol&&symbol!==network.nativeAsset&&!(symbol==='MATIC'&&network.nativeAsset==='POL')){setImport({error:`These files are in ${esc(symbol)}, but ${esc(network.name)} uses ${esc(network.nativeAsset)}. Choose a wallet on the network the files came from.`});return}
  const datasets=WalletSync.csvDatasets(usable),fetched=WalletSync.normalizeHistory(datasets,{address,chainId:network.chainId,hiddenContracts:hiddenContractsFor(network.chainId)});
  fetched.datasetCounts=Object.fromEntries(Object.entries(datasets).filter(([,rows])=>rows.length).map(([kind,rows])=>[kind,rows.length]));
  if(!fetched.records.length){setImport({error:'No movements of this wallet were found in these files.'});return}
  if(!target.wallet||target.wallet.unsaved)db.wallets.push({id:nextWalletId(),name:name||target.wallet.name,description:'',token:network.nativeAsset,network:network.id,address,tokenAddress:'',decimals:18});
  let booked;
  try{booked=bookWalletHistory(address,network.chainId,fetched,{csvImportedAt:new Date().toISOString()})}catch(error){setImport({error:esc(error.message)});return}
  const {added,already,imported,sync}=booked,stats=fetched.stats,key=walletKeyCase(`${network.id}:${address}`),left=fileImport.files.length-usable.length;
  const title=walletChoices().find(choice=>choice.key===key)?.name||'';
  setImport({key,done:`Imported into <b>${esc(title)}</b>: <b>${added} new</b>, ${already} already there.${stats.failed?` ${plural(stats.failed,'failed transaction')} booked as gas fee only.`:''}${stats.zeroValue?` ${plural(stats.zeroValue,'zero-value transfer')} left out: these are address-poisoning attempts.`:''}${left?` ${plural(left,'file')} left out: import ${left===1?'it':'them'} separately.`:''}`});
  render();
  const fake=new Set(fakeCandidatesFor(sync).filter(item=>item.verdict==='likely').map(item=>item.contract));
  await priceImported(imported.filter(tx=>!tx.nft&&!fake.has(String(tx.tokenContract||'').toLowerCase())));
}
async function priceImported(rows){
  const missing=rows.filter(tx=>!(Number(tx.price)>0));
  if(missing.length)await updateImportedPrices(missing,'fileImportPrices','Fetching missing prices…');
}

/* Other files: confirm the columns */
function importPreview(){
  const {table,mapping,template,order}=fileImport;
  if(!table)return{};
  if(mapping.date<0||mapping.qty<0||order==='ambiguous')return{blocked:true};
  const wallet=walletOfChoice(importChoice());
  return FileImport.mapRows(table,mapping,{template,defaultAsset:wallet?.token||'',currency:db.settings.currency,dateOrder:order==='dmy'?'dmy':'mdy'});
}
function mapImportColumn(field,value){
  const mapping={...fileImport.mapping,[field]:Number(value)};
  setImport({mapping,order:field==='date'?FileImport.detectDateOrder(fileImport.table,mapping):fileImport.order});
}
function importStepColumns(){
  const {table,mapping,order}=fileImport,result=importPreview(),choice=importChoice(),sample=index=>table.rows.map(row=>row[index]).find(Boolean)||'';
  const row=field=>`<div class="column-row"><label for="map-${field.id}">${field.label}${field.required?' *':''}</label><select id="map-${field.id}" onchange="mapImportColumn('${field.id}',this.value)"><option value="-1">${field.required?'Choose a column':'Not in this file'}</option>${table.headers.map((header,index)=>`<option value="${index}" ${mapping[field.id]===index?'selected':''}>${esc(header)}</option>`).join('')}</select><small title="${esc(mapping[field.id]>=0?sample(mapping[field.id]):'')}">${esc(mapping[field.id]>=0?sample(mapping[field.id]):'')}</small></div>`;
  const inFile=field=>field.required||mapping[field.id]>=0,absent=FileImport.FIELDS.filter(field=>!inFile(field));
  const fields=FileImport.FIELDS.filter(inFile).map(row).join('')+(absent.length?`<details class="column-more" ${fileImport.more?'open':''} ontoggle="fileImport.more=this.open"><summary>${plural(absent.length,'column')} not found: ${esc(absent.map(field=>field.label.replace(/ \(.*/,'')).join(', '))}</summary>${absent.map(row).join('')}</details>`:'');
  const reasons=new Map();for(const item of result.skipped||[])reasons.set(item.reason,(reasons.get(item.reason)||0)+1);
  const askOrder=order!=='none'?`<div class="flow-field"><label for="importDateOrder">How are dates written? For example ${esc(sample(mapping.date))}</label><select id="importDateOrder" onchange="setImport({order:this.value})">${order==='ambiguous'?'<option value="ambiguous" selected disabled>Choose: the file could mean either</option>':''}<option value="dmy" ${order==='dmy'?'selected':''}>Day / month / year</option><option value="mdy" ${order==='mdy'?'selected':''}>Month / day / year</option></select></div>`:'';
  const preview=result.blocked?`<p class="sync-message warn">${order==='ambiguous'?'Choose how the dates are written.':'Choose the columns marked with *.'}</p>`:`<div class="tablewrap flow-preview"><table><thead><tr><th>DATE</th><th>TYPE</th><th>COIN</th><th>AMOUNT</th><th>PRICE</th><th>FEE</th></tr></thead><tbody>${result.records.slice(0,5).map(tx=>`<tr><td>${esc(tx.date)}</td><td>${esc(tx.type)}</td><td>${esc(tx.asset)}</td><td>${quantity(tx.qty)}</td><td>${tx.price?money(tx.price):'—'}</td><td>${tx.fee?`${quantity(tx.fee)} ${esc(tx.feeAsset||tx.feeCurrency||'')}`:'—'}</td></tr>`).join('')||'<tr><td colspan="6" class="empty-state">No row can be imported with these columns.</td></tr>'}</tbody></table></div>
  ${reasons.size?`<p class="small">Left out: ${[...reasons].map(([reason,count])=>`${plural(count,'row')} (${esc(reason.charAt(0).toLowerCase()+reason.slice(1))})`).join(', ')}.</p>`:''}${result.unclear?`<p class="sync-message warn">${plural(result.unclear,'row')} ${result.unclear===1?'does':'do'} not say whether coins came in or went out. ${result.unclear===1?'It is':'They are'} booked as Transfer, which does not change the balance. Check the Type column, or edit them later.</p>`:''}`;
  return `<p>Import <b>${esc(fileImport.fileName)}</b> into <b>${esc(choice?.name||'')}</b>. Check that each column was understood.</p><div class="column-map">${fields}</div>${askOrder}<h3 class="flow-subhead">Preview</h3>${preview}`;
}
async function importMappedFile(){
  const choice=importChoice(),wallet=walletOfChoice(choice),result=importPreview();
  if(!wallet||!result.records?.length)return;
  const savedBefore=localStorage.getItem(KEY),account=wallet.accountId;
  const existing=db.transactions.filter(tx=>tx.accountId===account),{fresh,already}=FileImport.newRecords(result.records,existing,account);
  const start=db.transactions.length;
  let stamp=Date.now()*1000;const used=new Set(db.transactions.map(tx=>Number(tx.id)));
  for(const record of fresh){
    while(used.has(stamp))stamp++;
    db.transactions.push({...record,id:stamp++,category:defaultCategory(record.type),source:`file-${fileImport.template}`,wallet:choice.name,accountId:account,status:'Needs review',reconciled:false});
  }
  const imported=db.transactions.slice(start);
  postPendingTransactions(imported);
  let saved=wallet;
  if(wallet.unsaved){const {unsaved,...rest}=wallet;saved={...rest,id:nextWalletId(),description:'',token:rest.token||result.records[0].asset,network:'',address:'',tokenAddress:'',decimals:18};db.wallets.push(saved)}
  saved.lastImportedAt=new Date().toISOString();
  try{save()}catch(error){
    db=JSON.parse(savedBefore);
    setImport({error:'This browser has no room left for these transactions (about 5 MB for the whole workspace). Nothing was imported.'});return;
  }
  setImport({done:`Imported into <b>${esc(choice.name)}</b>: <b>${fresh.length} new</b>, ${already} already there.${result.skipped.length?` ${plural(result.skipped.length,'row')} left out.`:''}`});
  render();
  await priceImported(imported);
}

/* ---------- Import / Export page ---------- */
function importExport(){
  const choices=walletChoices(),count=kind=>choices.filter(choice=>choice.kind===kind).length;
  const step=(title,text,buttons)=>`<div><strong>${title}</strong><span class="small">${text}</span><div class="row">${buttons}</div></div>`;
  shell('Import / Export',`<section class="card"><h2>Bring transactions in</h2><p class="small">Every transaction belongs to a wallet. Add the wallet first, then sync it or import a file into it.</p><div class="import-export-actions import-ways">
    ${step('Blockchain wallet',`Has a public address. Add it, open it and press Sync. You have ${plural(count('wallet'),'blockchain wallet')}.`,`<button type="button" class="btn" onclick="addWallet('wallet')">+ Add wallet</button><a class="btn alt" href="wallets.html#tab=wallet">Open wallets</a>`)}
    ${step('Imported wallet',`An exchange account or your own records, filled from files. You have ${plural(count('imported'),'imported wallet')}.`,`<button type="button" class="btn" onclick="addWallet('imported')">+ Add wallet</button><a class="btn alt" href="wallets.html#tab=imported">Open wallets</a>`)}
    ${step('Import a file','Coinbase, Binance, Kraken, a block explorer, our template, or any CSV you match yourself.',`<button type="button" class="btn" onclick="openFileImport()">Import file</button><button type="button" class="btn alt" onclick="downloadImportTemplate()">Download template</button>`)}
  </div></section>
  <section class="card section"><h2>Export or restore data</h2><p class="small">Download a transaction CSV, save a full workspace backup, or restore from a backup file.</p><div class="import-export-actions"><div><strong>Transactions</strong><span class="small">Export transaction rows as CSV.</span><button class="btn alt" onclick="csv()">Export transactions CSV</button></div><div><strong>Full workspace</strong><span class="small">Includes transactions, wallets, accounts and settings.</span><div class="row"><button class="btn alt" onclick="backup()">Download backup</button><label class="btn alt import-restore">Choose backup<input id="restore" type="file" accept=".json" hidden></label></div><p class="small" id="restoreStatus" aria-live="polite">A validation preview appears before any restore is applied.</p></div></div></section><section class="card section"><h2>Data integrity</h2><p class="small">Check for duplicate transaction identifiers, repeated import keys, missing journal references, and unbalanced entries. The check is read-only.</p><button class="btn alt" type="button" onclick="checkWorkspaceIntegrity()">Check workspace integrity</button></section>`);
  document.getElementById('restore').onchange=restoreBackup;
}
