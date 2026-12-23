
const KEY='cryptoSubLedger_v2';
const seed={transactions:[],
accounts:[['1000','Cash and fiat','Asset'],['1100','Crypto assets','Asset'],['1200','Exchange receivable','Asset'],['2000','Exchange payable','Liability'],['3000','Owner equity','Equity'],['4000','Realized gains','Income'],['5000','Trading fees','Expense']],
settings:{org:'My Crypto Business',currency:'USD',method:'FIFO',country:'US'}};
let db=JSON.parse(localStorage.getItem(KEY)||'null')||JSON.parse(JSON.stringify(seed));
if(!Array.isArray(db.journalEntries))db.journalEntries=[];
if(!Array.isArray(db.wallets))db.wallets=[];
for(const name of ['walletSyncs','hiddenTokens','trustedTokens'])if(!Array.isArray(db[name]))db[name]=[];
if(!db.settings.country||db.settings.country==='Not configured'){
db.settings.country='US';
localStorage.setItem(KEY,JSON.stringify(db));
}
const file=location.pathname.split('/').pop()||'index.html',page=file.replace('.html','');
let transactionTab='all';
const nav=[
  ['index','◉ Overview','index.html'],
  ['transactions','⇄ Transactions','transactions.html'],
  ['sync','⟳ Wallet Sync','sync.html'],
  ['import-export','⇅ Import / Export','import-export.html'],
  ['wallets','◉ Wallets','wallets.html'],
  ['pricing','◇ Pricing','pricing.html'],
  ['assets','▦ Assets','assets.html'],
  ['categories','◫ Categories','categories.html'],
  ['reports','▥ Reports','reports.html'],
  ['journal','≡ General Ledger','journal.html'],
  ['tax','% Crypto Tax','tax.html'],
  ['accounts','≡ Chart of Accounts','accounts.html'],
  ['settings','⚙ Settings','settings.html']
];
let dashboardRange='90d';
const moneyIn=(n,currency)=>new Intl.NumberFormat('en-US',{style:'currency',currency}).format(+n||0);
const money=n=>moneyIn(n,db.settings.currency);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusBadge=(text,tone='unavailable')=>`<span class="status-badge ${tone}">${esc(text)}</span>`;
const val=t=>t.qty*t.price;
const costBasisMethods=['FIFO','LIFO','Average Cost'];
const transactionCategories=['Trading','Wallet movement','Income','Operating expense','Other'];
const numeric=n=>Number.isFinite(Number(n))?Number(n):0;
function defaultCategory(type){
  if(['Buy','Sell'].includes(type))return'Trading';
  if(['Deposit','Withdrawal','Transfer'].includes(type))return'Wallet movement';
  if(type==='Reward')return'Income';
  if(type==='Fee')return'Operating expense';
  return'Other';
}
function transactionCategory(tx){
  return transactionCategories.includes(tx.category)?tx.category:defaultCategory(tx.type);
}
function ensureAccountingSchema(){
  const required=[
    ['4100','Crypto rewards income','Income'],
    ['5100','Realized losses','Expense']
  ];
  let changed=false;
  for(const account of required){
    if(!db.accounts.some(existing=>String(existing[0])===account[0])){
      db.accounts.push(account);changed=true;
    }
  }
  if(changed)save();
}
function moneyRound(value){
  return Number.isFinite(Number(value))?Math.round((Number(value)+Number.EPSILON)*100)/100:NaN;
}
function journalAmount(value){
  return Math.round(moneyRound(value)*100);
}
function accountName(code){
  const account=db.accounts.find(item=>String(item[0])===String(code));
  return account?String(account[1]):`Account ${code}`;
}
function activeJournalEntry(transactionId){
  return db.journalEntries.find(entry=>Number(entry.transactionId)===Number(transactionId)&&entry.status==='Posted'&&!entry.reverses);
}
function journalStatus(tx){
  if(tx.accountingStatus)return tx.accountingStatus;
  return activeJournalEntry(tx.id)?'Posted':'Not posted';
}
function journalLine(code,debit,credit,asset='',quantity=0){
  return{accountCode:String(code),accountName:accountName(code),debit:moneyRound(debit),credit:moneyRound(credit),asset,quantity};
}
function saveJournalEntry(tx,lines,memo,isReversal=false,reverses=''){
  const debit=lines.reduce((sum,line)=>sum+journalAmount(line.debit),0);
  const credit=lines.reduce((sum,line)=>sum+journalAmount(line.credit),0);
  if(!lines.length||debit!==credit||lines.some(line=>!Number.isFinite(line.debit)||!Number.isFinite(line.credit)||line.debit<0||line.credit<0)){
    tx.accountingStatus='Pending: journal did not balance';
    return null;
  }
  const id=`J-${Date.now()}-${Math.floor(Math.random()*10000)}`;
  const entry={id,transactionId:tx.id,date:tx.date,currency:db.settings.currency,memo,status:'Posted',createdAt:new Date().toISOString(),lines,isReversal,reverses};
  db.journalEntries.push(entry);
  tx.journalEntryId=id;
  tx.accountingStatus=isReversal?'Not posted':`Posted · ${id}`;
  return entry;
}
function reverseJournalEntries(tx,reason){
  const active=db.journalEntries.filter(entry=>Number(entry.transactionId)===Number(tx.id)&&entry.status==='Posted'&&!entry.reverses);
  for(const entry of active){
    entry.status='Reversed';entry.reversedAt=new Date().toISOString();entry.reversalReason=reason;
    const lines=entry.lines.map(line=>journalLine(line.accountCode,line.credit,line.debit,line.asset,line.quantity));
    const reversal=saveJournalEntry(tx,lines,`Reversal of ${entry.id}: ${reason}`,true,entry.id);
    if(reversal)reversal.transactionId=entry.transactionId;
  }
  return active.length>0;
}
function postTransaction(tx){
  if(activeJournalEntry(tx.id)){tx.accountingStatus=`Posted · ${activeJournalEntry(tx.id).id}`;return true}
  const amount=transactionPrice(tx);
  if(amount===null){tx.accountingStatus='Pending: missing reporting-currency price';return false}
  const gross=moneyRound(amount);
  if(!Number.isFinite(gross)||gross<=0){tx.accountingStatus='Pending: missing reporting-currency price';return false}
  const fee=transactionFee(tx);
  if(fee===null){tx.accountingStatus='Pending: fee needs valuation';return false}
  const valuedFee=moneyRound(fee);
  if(!Number.isFinite(valuedFee)||valuedFee<0){tx.accountingStatus='Pending: invalid fee';return false}
  let lines=[];
  if(tx.type==='Buy'){
    lines=[journalLine('1100',gross+valuedFee,0,tx.asset,Number(tx.qty)||0),journalLine('1000',0,gross+valuedFee)];
  }else if(tx.type==='Sell'){
    const tax=calculateTaxResults(db.transactions,db.settings.method);
    const sale=tax.sales.find(item=>Number(item.tx.id)===Number(tx.id));
    if(!sale||!sale.complete){tx.accountingStatus=sale?.unknownQty>1e-10?'Pending: cost basis incomplete':'Pending: sale needs price or fee review';return false}
    if(sale.fee===null){tx.accountingStatus='Pending: fee needs valuation';return false}
    const saleGross=moneyRound(sale.grossProceeds),saleFee=moneyRound(sale.fee),basis=moneyRound(sale.costBasis);
    if(!Number.isFinite(saleGross)||!Number.isFinite(saleFee)||!Number.isFinite(basis)||saleGross<saleFee||basis<0){tx.accountingStatus='Pending: invalid sale values';return false}
    lines=[journalLine('1000',saleGross-saleFee,0),journalLine('1100',0,basis,tx.asset,Number(tx.qty)||0)];
    if(saleFee>0)lines.push(journalLine('5000',saleFee,0));
    const gain=moneyRound(saleGross-basis);
    if(gain>0)lines.push(journalLine('4000',0,gain));
    else if(gain<0)lines.push(journalLine('5100',Math.abs(gain),0));
  }else if(tx.type==='Reward'){
    if(valuedFee>0){tx.accountingStatus='Pending: reward fee needs review';return false}
    lines=[journalLine('1100',gross,0,tx.asset,Number(tx.qty)||0),journalLine('4100',0,gross)];
  }else if(tx.type==='Fee'){
    if(valuedFee>0){tx.accountingStatus='Pending: fee transaction needs review';return false}
    lines=[journalLine('5000',gross,0),journalLine('1100',0,gross,tx.asset,Number(tx.qty)||0)];
  }else{
    tx.accountingStatus='Pending: movement needs wallet/account mapping';
    return false;
  }
  return Boolean(saveJournalEntry(tx,lines,`${tx.type} · ${tx.asset}`));
}
function postPendingTransactions(transactions){
  for(const tx of transactions)postTransaction(tx);
}
function rebuildPostedSales(){
  for(const tx of db.transactions.filter(item=>item.type==='Sell'&&activeJournalEntry(item.id))){
    reverseJournalEntries(tx,'Cost-basis method changed');
    postTransaction(tx);
  }
}
function transactionCurrency(tx){
  if(tx.priceCurrency)return tx.priceCurrency;
  const source=String(tx.priceSource||'').match(/\((USD|EUR|GBP|AUD|CAD|PKR)\)/);
  return source?source[1]:'USD';
}
function transactionPrice(tx){
  const qty=Number(tx.qty),price=Number(tx.price);
  if(!Number.isFinite(qty)||qty<=0||!Number.isFinite(price)||price<=0||transactionCurrency(tx)!==db.settings.currency)return null;
  return qty*price;
}
function transactionFee(tx){
  const fee=Number(tx.fee)||0;
  if(fee<=0)return 0;
  if(tx.feeAsset||String(tx.source||'').startsWith('etherscan'))return null;
  const currency=tx.feeCurrency||tx.priceCurrency||'USD';
  return currency===db.settings.currency?fee:null;
}
function feeDisplay(tx){
  const fee=Number(tx.fee)||0;
  if(fee<=0)return money(0);
  if(tx.feeAsset||String(tx.source||'').startsWith('etherscan'))return `${quantity(fee)} ${tx.feeAsset||'ETH'}`;
  return moneyIn(fee,tx.feeCurrency||tx.priceCurrency||'USD');
}
function transactionYear(tx){
  const year=String(tx.date||'').slice(0,4);
  return /^\d{4}$/.test(year)?Number(year):null;
}
function isLongTermHolding(acquiredDate,soldDate){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(acquiredDate||''))||!/^\d{4}-\d{2}-\d{2}$/.test(String(soldDate||'')))return null;
  const acquired=new Date(`${acquiredDate}T00:00:00Z`),sold=new Date(`${soldDate}T00:00:00Z`);
  if(Number.isNaN(acquired.getTime())||Number.isNaN(sold.getTime())||sold<=acquired)return false;
  const anniversary=new Date(acquired);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear()+1);
  return sold>anniversary;
}
function calculateTaxResults(transactions,method){
  if(!costBasisMethods.includes(method))return{supported:false,method,sales:[],totalProceeds:0,totalKnownBasis:0,totalGain:0,completeCount:0,missingPriceCount:0,unknownBasisCount:0};
  const inventories=new Map(),sales=[],pairedDeposits=new Set(),transferOut=new Map();
  const ordered=transactions.filter(tx=>!tx.spam).map((tx,index)=>({tx,index})).sort((a,b)=>String(a.tx.date||'').localeCompare(String(b.tx.date||''))||a.index-b.index);
  const tolerance=1e-10,transferGroups=new Map();
  const accountKey=tx=>String(tx.accountId||'__unassigned__');
  const lotsFor=(asset,account,create=false)=>{
    let accounts=inventories.get(asset);
    if(!accounts&&create){accounts=new Map();inventories.set(asset,accounts)}
    let lots=accounts?.get(account);
    if(!lots&&create){lots=[];accounts.set(account,lots)}
    return lots||[];
  };
  for(const {tx} of ordered){
    if(!tx.txHash||!tx.accountId||!['Withdrawal','Deposit'].includes(tx.type))continue;
    const asset=String(tx.asset||'').trim().toUpperCase(),event=tx.logIndex??tx.traceId??'';
    const key=`${String(tx.txHash).toLowerCase()}|${asset}|${tx.chainId||tx.network||''}|${event}`;
    if(!transferGroups.has(key))transferGroups.set(key,{out:[],in:[]});
    transferGroups.get(key)[tx.type==='Withdrawal'?'out':'in'].push(tx);
  }
  for(const group of transferGroups.values()){
    const usedDeposits=new Set();
    for(const outgoing of group.out){
      const outQty=Number(outgoing.qty);
      if(!Number.isFinite(outQty)||outQty<=0)continue;
      const deposit=group.in.find(candidate=>{
        if(usedDeposits.has(candidate)||accountKey(candidate)===accountKey(outgoing))return false;
        const inQty=Number(candidate.qty),fee=String(outgoing.feeAsset||'').toUpperCase()===String(outgoing.asset||'').toUpperCase()?Number(outgoing.fee)||0:0;
        const allowed=Math.max(1e-8,Math.min(outQty,inQty)*1e-8);
        return Number.isFinite(inQty)&&inQty>0&&outQty+allowed>=inQty&&outQty-inQty<=fee+allowed;
      });
      if(!deposit)continue;
      usedDeposits.add(deposit);pairedDeposits.add(deposit);
      transferOut.set(outgoing,{deposit,quantity:Number(deposit.qty),consume:outQty});
    }
  }
  ordered.sort((a,b)=>String(a.tx.date||'').localeCompare(String(b.tx.date||''))||
    Number(transferOut.has(b.tx))-Number(transferOut.has(a.tx))||a.index-b.index);
  let eventOrder=0;
  for(const {tx} of ordered){
    const currentOrder=eventOrder++;
    const asset=String(tx.asset||'').trim().toUpperCase();
    const qty=Number(tx.qty);
    if(!asset||!Number.isFinite(qty)||qty<=0)continue;
    if(['Buy','Reward','Deposit'].includes(tx.type)){
      if(pairedDeposits.has(tx))continue;
      const priceValue=transactionPrice(tx),fee=transactionFee(tx);
      let basis=null;
      if(tx.type!=='Deposit'&&priceValue!==null&&fee!==null)basis=priceValue+fee;
      const lots=lotsFor(asset,accountKey(tx),true);
      lots.push({qty,basis,unitBasis:basis===null?null:basis/qty,date:tx.date,type:tx.type,sequence:currentOrder});
      continue;
    }
    const transfer=transferOut.get(tx);
    if(transfer){
      const source=lotsFor(asset,accountKey(tx)),destination=lotsFor(asset,accountKey(transfer.deposit),true);
      let consume=transfer.consume,move=transfer.quantity;
      for(const lot of [...source].sort((a,b)=>a.sequence-b.sequence)){
        if(consume<=tolerance)break;
        if(lot.qty<=tolerance)continue;
        const removed=Math.min(consume,lot.qty),moved=Math.min(move,removed);
        if(moved>tolerance){
          const basis=lot.unitBasis===null?null:lot.unitBasis*moved;
          destination.push({...lot,qty:moved,basis});
          move-=moved;
        }
        lot.qty-=removed;
        if(lot.basis!==null)lot.basis=Math.max(0,lot.basis-(lot.unitBasis||0)*removed);
        consume-=removed;
      }
      if(move>tolerance)destination.push({qty:move,basis:null,unitBasis:null,date:tx.date,type:'Transfer (basis unknown)',sequence:currentOrder});
      continue;
    }
    if(tx.type!=='Sell')continue;
    const lots=lotsFor(asset,accountKey(tx));
    lots.sort((a,b)=>a.sequence-b.sequence);
    let remaining=qty,costBasis=0,unknownQty=0;
    const matches=[];
    if(method==='Average Cost'){
      const knownLots=lots.filter(lot=>lot.basis!==null&&lot.qty>tolerance);
      const knownQty=knownLots.reduce((sum,lot)=>sum+lot.qty,0);
      const knownBasis=knownLots.reduce((sum,lot)=>sum+lot.basis,0);
      const knownUsed=Math.min(remaining,knownQty);
      if(knownQty>tolerance&&knownUsed>0){
        const average=knownBasis/knownQty;
        costBasis+=average*knownUsed;
        const fraction=knownUsed/knownQty;
        for(const lot of knownLots){
          const used=lot.qty*fraction;
          matches.push({date:lot.date,type:lot.type,quantity:used,basis:lot.unitBasis===null?null:lot.unitBasis*used});
          lot.qty*=1-fraction;lot.basis*=1-fraction;
        }
        remaining-=knownUsed;
      }
      const unknownLots=lots.filter(lot=>lot.basis===null&&lot.qty>tolerance);
      for(const lot of unknownLots){
        if(remaining<=tolerance)break;
        const used=Math.min(remaining,lot.qty);
        lot.qty-=used;unknownQty+=used;remaining-=used;
        matches.push({date:lot.date,type:lot.type,quantity:used,basis:null});
      }
    }else{
      const selection=method==='LIFO'?[...lots].reverse():lots;
      for(const lot of selection){
        if(remaining<=tolerance)break;
        if(lot.qty<=tolerance)continue;
        const used=Math.min(remaining,lot.qty);
        if(lot.basis===null){unknownQty+=used;matches.push({date:lot.date,type:lot.type,quantity:used,basis:null})}
        else{
          const basis=lot.unitBasis*used;
          costBasis+=basis;
          lot.basis=Math.max(0,lot.basis-basis);
          matches.push({date:lot.date,type:lot.type,quantity:used,basis});
        }
        lot.qty-=used;remaining-=used;
      }
    }
    unknownQty+=Math.max(0,remaining);
    if(remaining>tolerance)matches.push({date:'',type:'Unmatched',quantity:remaining,basis:null});
    const grossProceeds=transactionPrice(tx);
    const fee=transactionFee(tx);
    const netProceeds=grossProceeds===null||fee===null?null:grossProceeds-fee;
    const complete=netProceeds!==null&&unknownQty<=tolerance;
    sales.push({tx,asset,qty,grossProceeds,fee,netProceeds,costBasis,unknownQty,complete,gain:complete?netProceeds-costBasis:null,matches});
  }
  const knownProceeds=sales.reduce((sum,sale)=>sum+(sale.grossProceeds??0),0);
  const totalKnownBasis=sales.reduce((sum,sale)=>sum+sale.costBasis,0);
  return{
    supported:true,method,sales,totalProceeds:knownProceeds,totalKnownBasis,
    totalGain:sales.reduce((sum,sale)=>sum+(sale.gain??0),0),
    completeCount:sales.filter(sale=>sale.complete).length,
    missingPriceCount:sales.filter(sale=>sale.grossProceeds===null).length,
    unknownBasisCount:sales.filter(sale=>sale.unknownQty>tolerance).length
  };
}
function save(){localStorage.setItem(KEY,JSON.stringify(db))}
function setTheme(theme,persist=false){document.documentElement.dataset.theme=theme;if(persist)localStorage.setItem('subledger-theme',theme);const button=document.querySelector('#themeToggle');if(button){button.setAttribute('aria-label',`Switch to ${theme==='dark'?'light':'dark'} mode`);button.setAttribute('aria-pressed',String(theme==='dark'))}}
function toggleTheme(){setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark',true)}
function shell(title,content){
  document.title='Apna SubLedger | '+title;
  const isOverview=page==='index';
  const theme=document.documentElement.dataset.theme==='dark'?'dark':'light';
  const themeButton=`<button type="button" class="theme-toggle" id="themeToggle" aria-label="Switch to ${theme==='dark'?'light':'dark'} mode" aria-pressed="${theme==='dark'}" onclick="toggleTheme()"><span class="theme-toggle-track" aria-hidden="true"><svg class="theme-icon sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3.5"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"></path></svg><svg class="theme-icon moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20.2 15.4A8.5 8.5 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z"></path></svg><span class="theme-toggle-thumb"></span></span></button>`;
  document.querySelector('#app').innerHTML=`<div class="shell"><aside class="side"><div class="brand">◈ Apna <span>SubLedger</span></div><nav class="nav" aria-label="Main navigation"><small>WORKSPACE</small>${nav.map(n=>`<a class="${page===n[0]?'active':''}" ${page===n[0]?'aria-current="page"':''} href="${n[2]}">${n[1]}</a>`).join('')}</nav><p class="small side-foot">Private local workspace<br>Data stays in this browser</p></aside><main><header class="top"><div class="top-title"><div class="kicker">${isOverview?'PORTFOLIO OVERVIEW':'CRYPTO ACCOUNTING WORKSPACE'}</div><h1>${title}</h1><div class="muted">${esc(db.settings.org)}${isOverview?'':` · ${db.settings.currency}`}</div></div><div class="top-actions">${themeButton}${isOverview?'<span class="sync-status"><span aria-hidden="true">●</span> Private · Local</span>':'<span class="pill">● Local workspace</span>'}</div></header>${content}<div class="foot">Prototype only · Data stays in this browser · Back up regularly.</div></main></div>`;
}
function table(rows,selectable=false,transactionIndices=null){
  const indices=selectable?(transactionIndices||new Map(db.transactions.map((tx,index)=>[tx,index]))):null;
  const selectionHeading=selectable?'<th class="transaction-select-cell">SELECT</th>':'';
  const columns=selectable?13:12;
  const bodyRows=rows.length?rows.map(t=>{
    const selectionCell=selectable?`<td class="transaction-select-cell"><input type="checkbox" class="transaction-select" data-transaction-index="${indices.get(t)}" aria-label="Select ${esc(t.date)} ${esc(t.asset)} ${esc(t.type)} transaction"></td>`:'';
    return `<tr>${selectionCell}<td>${esc(t.date)}</td><td><b>${esc(t.asset)}</b>${t.spam?' <span class="tag pending" title="Confirmed fake token: kept for the record, excluded from holdings, pricing and tax">Fake</span>':''}</td><td>${esc(t.type)}</td><td>${esc(transactionCategory(t))}</td><td>${t.qty}</td><td title="${esc(t.priceSource||'')}">${money(t.price)}</td><td class="${flowDirection(t)==='in'?'positive-amount':flowDirection(t)==='out'?'negative-amount':''}">${money(val(t))}</td><td>${esc(feeDisplay(t))}</td><td><span class="tag ${t.status==='Reviewed'?'':'pending'}">${esc(t.status||'Needs review')}</span></td><td><span class="tag ${journalStatus(t).startsWith('Posted')?'':'pending'}">${esc(journalStatus(t))}</span></td><td><button type="button" class="reconcile-toggle ${t.reconciled===true?'reconciled':'unreconciled'}" aria-pressed="${t.reconciled===true}" title="${t.reconciled===true?'Click to mark as not reconciled':'Click to mark as reconciled'}" onclick="toggleReconciliation(${Number(t.id)})"><span aria-hidden="true">●</span> ${t.reconciled===true?'Reconciled':'Not reconciled'}</button></td><td><div class="table-actions"><button class="btn alt" onclick="editTransaction(${Number(t.id)})">Edit</button><button class="btn alt" onclick="categorizeTransaction(${Number(t.id)})">Categorize</button><button class="btn alt" onclick="review(${Number(t.id)})">Review</button><button class="btn warn" onclick="removeTx(${Number(t.id)})">×</button></div></td></tr>`;
  }).join(''):`<tr><td colspan="${columns}">No transactions yet.</td></tr>`;
  return `<div class="tablewrap"><table><thead><tr>${selectionHeading}<th>DATE</th><th>ASSET</th><th>TYPE</th><th>CATEGORY</th><th>QUANTITY</th><th>UNIT PRICE</th><th>VALUE</th><th>FEE</th><th>REVIEW</th><th>ACCOUNTING</th><th>RECONCILIATION</th><th></th></tr></thead><tbody>${bodyRows}</tbody></table></div>`;
}
function add(){
  document.querySelector('#modal')?.remove();
  document.body.insertAdjacentHTML('beforeend',`<dialog id="modal"><form id="txform"><h2>Add transaction</h2><div class="formgrid">
    <div class="field"><label>Date</label><input name="date" type="date" required value="${new Date().toISOString().slice(0,10)}"></div>
    <div class="field"><label>Asset</label><input name="asset" placeholder="BTC" required></div>
    <div class="field"><label>Type</label><select name="type">${['Buy','Sell','Deposit','Withdrawal','Transfer','Reward','Fee'].map(x=>`<option>${x}</option>`)}</select></div>
    <div class="field"><label>Quantity</label><input name="qty" type="number" min="0" step="any" required></div>
    <div class="field"><label>Unit price (${db.settings.currency})</label><input name="price" type="number" min="0" step="any" required></div>
    <div class="field"><label>Fee (${db.settings.currency})</label><input name="fee" type="number" min="0" step="any" value="0"></div>
    <div class="field"><label for="txFrom">From Address</label><input id="txFrom" name="from" type="text" autocomplete="off" placeholder="Source wallet address"></div>
    <div class="field"><label for="txTo">To Address</label><input id="txTo" name="to" type="text" autocomplete="off" placeholder="Destination wallet address"></div>
    <div class="field"><label for="txWallet">Wallet Name</label><input id="txWallet" name="wallet" type="text" autocomplete="off" placeholder="Wallet or exchange name"></div>
  </div><div class="actions"><button type="button" class="btn alt" onclick="modal.close()">Cancel</button> <button class="btn">Save</button></div></form></dialog>`);
  const dialog=document.getElementById('modal');
  dialog.showModal();
  document.getElementById('txform').onsubmit=e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget),type=form.get('type');
    const tx={id:Date.now(),date:form.get('date'),asset:String(form.get('asset')).trim().toUpperCase(),type,category:defaultCategory(type),qty:Number(form.get('qty')),price:Number(form.get('price')),priceCurrency:db.settings.currency,fee:Number(form.get('fee'))||0,feeCurrency:db.settings.currency,from:String(form.get('from')||'').trim(),to:String(form.get('to')||'').trim(),wallet:String(form.get('wallet')||'').trim(),status:'Needs review',reconciled:false};
    db.transactions.push(tx);postTransaction(tx);save();dialog.close();render();
  };
  dialog.addEventListener('close',()=>dialog.remove());
}
function review(id){let t=db.transactions.find(x=>x.id===id);t.status=t.status==='Reviewed'?'Needs review':'Reviewed';save();render()}
function toggleReconciliation(id){
  const tx=db.transactions.find(item=>Number(item.id)===Number(id));if(!tx)return;
  tx.reconciled=tx.reconciled!==true;
  if(tx.reconciled)tx.reconciledAt=new Date().toISOString();
  else delete tx.reconciledAt;
  save();render();
}
function categorizeTransaction(id){
  const tx=db.transactions.find(item=>Number(item.id)===Number(id));if(!tx)return;
  document.querySelector('#modal')?.remove();
  const options=transactionCategories.map(category=>`<option ${category===transactionCategory(tx)?'selected':''}>${esc(category)}</option>`).join('');
  document.body.insertAdjacentHTML('beforeend',`<dialog id="modal"><form id="categoryForm"><h2>Categorize transaction</h2><p class="small">${esc(tx.date)} · ${esc(tx.asset)} · ${esc(tx.type)}</p><div class="field"><label for="transactionCategory">Category</label><select id="transactionCategory" name="category">${options}</select></div><div class="actions"><button type="button" class="btn alt" onclick="modal.close()">Cancel</button> <button class="btn">Save category</button></div></form></dialog>`);
  const dialog=document.getElementById('modal');
  dialog.showModal();
  document.getElementById('categoryForm').onsubmit=e=>{
    e.preventDefault();tx.category=new FormData(e.currentTarget).get('category');save();dialog.close();render();
  };
  dialog.addEventListener('close',()=>dialog.remove());
}
function editTransaction(id){
  const tx=db.transactions.find(item=>Number(item.id)===Number(id));if(!tx)return;
  document.querySelector('#modal')?.remove();
  const types=['Buy','Sell','Deposit','Withdrawal','Transfer','Reward','Fee'];
  const currencies=['USD','PKR','EUR','GBP','CAD','AUD'];
  const priceCurrency=transactionCurrency(tx);
  const priorPrice=Number(tx.price);
  const priorAsset=String(tx.asset||'').toUpperCase();
  const priorType=tx.type;
  const feeAsset=tx.feeAsset||(Number(tx.fee)>0&&String(tx.source||'').startsWith('etherscan')?'ETH':'');
  const feeCurrency=tx.feeCurrency||tx.priceCurrency||'USD';
  const feeOptions=currencies.map(currency=>`<option value="${currency}" ${!feeAsset&&currency===feeCurrency?'selected':''}>${currency}</option>`).join('')+
    (feeAsset?`<option value="asset:${esc(feeAsset)}" selected>${esc(feeAsset)} (crypto)</option>`:'');
  document.body.insertAdjacentHTML('beforeend',`<dialog id="modal"><form id="txform"><h2>Edit transaction</h2><div class="formgrid">
    <div class="field"><label>Date</label><input name="date" type="date" required value="${esc(tx.date)}"></div>
    <div class="field"><label>Asset</label><input name="asset" required value="${esc(tx.asset)}"></div>
    <div class="field"><label>Type</label><select name="type">${types.map(type=>`<option ${type===tx.type?'selected':''}>${type}</option>`).join('')}</select></div>
    <div class="field"><label>Quantity</label><input name="qty" type="number" min="0" step="any" required value="${esc(tx.qty)}"></div>
    <div class="field"><label>Unit price</label><input name="price" type="number" min="0" step="any" required value="${esc(tx.price)}"></div>
    <div class="field"><label>Price currency</label><select name="priceCurrency">${currencies.map(currency=>`<option ${currency===priceCurrency?'selected':''}>${currency}</option>`).join('')}</select></div>
    <div class="field"><label>Fee amount</label><input name="fee" type="number" min="0" step="any" value="${esc(tx.fee||0)}"></div>
    <div class="field"><label>Fee unit</label><select name="feeUnit">${feeOptions}</select></div>
    <div class="field"><label for="txFrom">From Address</label><input id="txFrom" name="from" type="text" autocomplete="off" value="${esc(tx.from||'')}" placeholder="Source wallet address"></div>
    <div class="field"><label for="txTo">To Address</label><input id="txTo" name="to" type="text" autocomplete="off" value="${esc(tx.to||'')}" placeholder="Destination wallet address"></div>
    <div class="field"><label for="txWallet">Wallet Name</label><input id="txWallet" name="wallet" type="text" autocomplete="off" value="${esc(tx.wallet||'')}" placeholder="Wallet or exchange name"></div>
  </div><p class="small">Classify withdrawals carefully: a transfer between your wallets is not a sale. Crypto-denominated fees are not included in fiat proceeds until valued.</p><div class="actions"><button type="button" class="btn alt" onclick="modal.close()">Cancel</button> <button class="btn">Save changes</button></div></form></dialog>`);
  modal.showModal();
  txform.onsubmit=e=>{
    e.preventDefault();const form=new FormData(txform),unit=form.get('feeUnit');
    reverseJournalEntries(tx,'Transaction details edited');
    tx.date=form.get('date');tx.asset=String(form.get('asset')).trim().toUpperCase();tx.type=form.get('type');
    tx.qty=Number(form.get('qty'));tx.price=Number(form.get('price'));tx.priceCurrency=form.get('priceCurrency');tx.fee=Number(form.get('fee'))||0;
    tx.from=String(form.get('from')||'').trim();tx.to=String(form.get('to')||'').trim();tx.wallet=String(form.get('wallet')||'').trim();
    if(tx.type!==priorType&&tx.category===defaultCategory(priorType))tx.category=defaultCategory(tx.type);
    if(tx.price!==priorPrice||tx.priceCurrency!==priceCurrency||tx.asset!==priorAsset)delete tx.priceSource;
    if(String(unit).startsWith('asset:')){tx.feeAsset=String(unit).slice(6);delete tx.feeCurrency}
    else{delete tx.feeAsset;tx.feeCurrency=unit}
    tx.status='Needs review';tx.reconciled=false;delete tx.reconciledAt;postTransaction(tx);save();modal.close();render();
  };
  modal.addEventListener('close',()=>modal.remove());
}
function removeTx(id){const tx=db.transactions.find(item=>Number(item.id)===Number(id));if(!tx||!confirm('Delete this transaction? Posted journal entries will be reversed for audit.'))return;reverseJournalEntries(tx,'Transaction deleted');db.transactions=db.transactions.filter(item=>Number(item.id)!==Number(id));save();render()}
function csv(){let a=[['date','asset','type','category','quantity','unit_price','value','fee','from_address','to_address','wallet_name','status','reconciled','reconciled_at'],...db.transactions.map(t=>[t.date,t.asset,t.type,transactionCategory(t),t.qty,t.price,val(t),t.fee,t.from||'',t.to||'',t.wallet||'',t.status,t.reconciled===true,t.reconciledAt||''])];let link=document.createElement('a');link.href=URL.createObjectURL(new Blob([a.map(r=>r.map(value=>`"${String(value??'').replace(/"/g,'""')}"`).join(',')).join('\r\n')],{type:'text/csv'}));link.download='apna-subledger-transactions.csv';link.click()}
function quantity(n){return new Intl.NumberFormat('en-US',{maximumFractionDigits:8}).format(Number(n)||0)}
function flowDirection(tx){const type=String(tx.type||'').toLowerCase();if(['deposit','reward','buy'].includes(type))return'in';if(['withdrawal','sell','fee'].includes(type))return'out';return'neutral'}
function inRange(tx,range){
  if(range==='all')return true;
  const date=new Date(`${tx.date}T00:00:00`);
  if(Number.isNaN(date.getTime()))return false;
  const now=new Date();
  if(range==='ytd')return date.getFullYear()===now.getFullYear();
  const days=range==='30d'?30:90;
  const cutoff=new Date(now.getFullYear(),now.getMonth(),now.getDate()-days);
  return date>=cutoff&&date<=now;
}
function dashboardHoldings(){
  const assets=new Map();
  for(const tx of db.transactions){
    if(tx.spam)continue;
    const direction=flowDirection(tx);
    const asset=String(tx.asset||'').toUpperCase();
    if(!asset)continue;
    const source=String(tx.source||''),fee=Number(tx.fee)||0,feeAsset=String(tx.feeAsset||'').toUpperCase();
    const separateCryptoFee=fee>0&&feeAsset&&tx.type!=='Fee'&&(/^(etherscan-|exchange-)/.test(source));
    if(direction!=='neutral'||separateCryptoFee){
      const holding=assets.get(asset)||{asset,qty:0,activity:0,sources:new Set()};
      if(direction==='in')holding.qty+=Number(tx.qty)||0;
      if(direction==='out')holding.qty-=Number(tx.qty)||0;
      holding.activity+=1;holding.sources.add(walletSourceName(tx));assets.set(asset,holding);
    }
    if(separateCryptoFee){
      const feeHolding=assets.get(feeAsset)||{asset:feeAsset,qty:0,activity:0,sources:new Set()};
      feeHolding.qty-=fee;feeHolding.activity+=1;feeHolding.sources.add(walletSourceName(tx));assets.set(feeAsset,feeHolding);
    }
  }
  return [...assets.values()].filter(x=>Math.abs(x.qty)>1e-10).map(item=>({...item,sources:[...item.sources]})).sort((a,b)=>Math.abs(b.qty)-Math.abs(a.qty));
}
const walletSourcePrefixes=['etherscan-','mempool-','solana-','exchange-'];
function isWalletActivity(tx){return walletSourcePrefixes.some(source=>String(tx.source||'').startsWith(source))||Boolean(tx.wallet&&tx.wallet!=='Wallet not specified')}
function walletSourceName(tx){
  const source=String(tx.source||'');
  if(tx.network){
    const address=String(tx.wallet||'');
    return address?`${tx.network} · ${address.slice(0,6)}…${address.slice(-4)}`:String(tx.network);
  }
  if(tx.wallet)return String(tx.wallet);
  if(source.startsWith('etherscan-'))return'EVM wallet';
  if(source.startsWith('mempool-'))return'Bitcoin';
  if(source.startsWith('solana-'))return'Solana';
  if(source.startsWith('exchange-'))return source.replace('exchange-','');
  return source==='quick-entry'?'Manual entry':'Manual / imported';
}
function walletSourceGroups(transactions){
  const groups=new Map();
  for(const tx of transactions.filter(isWalletActivity)){
    const source=String(tx.source||''),key=String(tx.accountId||`${source}:${tx.wallet||''}`);
    const group=groups.get(key)||{label:walletSourceName(tx),type:source.startsWith('exchange-')?'Exchange':'Wallet / network',count:0,normalTxHashes:new Set(),normalUnlinked:0,internalTransfers:0,erc20Events:0,otherEtherscanRecords:0};
    group.count++;
    if(source.startsWith('etherscan-')){
      if(source.endsWith('-native')){
        if(tx.txHash)group.normalTxHashes.add(String(tx.txHash).toLowerCase());else group.normalUnlinked++;
      }else if(source.endsWith('-internal'))group.internalTransfers++;
      else if(source.endsWith('-erc20'))group.erc20Events++;
      else group.otherEtherscanRecords++;
    }
    groups.set(key,group);
  }
  return [...groups.values()];
}
function marketPriceFor(asset){
  const record=db.marketPrices?.[String(asset||'').toUpperCase()];
  return record?.source==='Binance'&&record.currency===db.settings.currency&&Number.isFinite(Number(record.price))?record:null;
}
function dashboardFlow(rows){
  const now=new Date(),months=[];
  for(let offset=5;offset>=0;offset--){
    const date=new Date(now.getFullYear(),now.getMonth()-offset,1);
    months.push({key:`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`,label:date.toLocaleDateString('en-US',{month:'short'}),in:0,out:0});
  }
  const byKey=new Map(months.map(m=>[m.key,m]));
  for(const tx of rows){
    if(!(Number(tx.price)>0))continue;
    const month=byKey.get(String(tx.date||'').slice(0,7));
    if(!month)continue;
    const direction=flowDirection(tx),amount=Math.max(0,val(tx));
    if(direction==='in')month.in+=amount;
    if(direction==='out')month.out+=amount;
  }
  const max=Math.max(0,...months.flatMap(m=>[m.in,m.out]));
  const bars=months.map(m=>{
    const inHeight=max?Math.max(m.in?3:0,m.in/max*100):0;
    const outHeight=max?Math.max(m.out?3:0,m.out/max*100):0;
    return `<div class="flow-month"><div class="flow-bars"><span class="flow-bar inflow" style="height:${inHeight}%" title="Inflow ${money(m.in)}" aria-label="Inflow ${money(m.in)}"></span><span class="flow-bar outflow" style="height:${outHeight}%" title="Outflow ${money(m.out)}" aria-label="Outflow ${money(m.out)}"></span></div><span class="flow-month-label">${m.label}</span></div>`;
  }).join('');
  return `<div class="flow-chart" role="img" aria-label="Six-month cash flow chart. Green bars are inflows; red bars are outflows. Only transactions with recorded prices are included.">${bars}</div>`;
}
function dashboard(){
  const filtered=db.transactions.filter(tx=>inRange(tx,dashboardRange));
  const pricedActivity=filtered.filter(tx=>Number(tx.price)>0).reduce((sum,tx)=>sum+Math.max(0,val(tx)),0);
  const portfolioHoldings=dashboardHoldings();
  const missingMarketPrices=portfolioHoldings.filter(item=>!marketPriceFor(item.asset)).length;
  const marketValue=portfolioHoldings.reduce((sum,item)=>sum+(marketPriceFor(item.asset)?item.qty*marketPriceFor(item.asset).price:0),0);
  const latestMarketUpdate=portfolioHoldings.map(item=>marketPriceFor(item.asset)?.lastUpdatedAt).filter(Boolean).sort().pop();
  const hasMarketValue=portfolioHoldings.length>0&&missingMarketPrices<portfolioHoldings.length;
  const portfolioNote=!portfolioHoldings.length?'No net holdings from recorded activity':missingMarketPrices?`${missingMarketPrices} of ${portfolioHoldings.length} assets need a current price`:`Prices updated ${latestMarketUpdate?new Date(latestMarketUpdate).toLocaleString():'—'}`;
  const taxResults=calculateTaxResults(db.transactions,db.settings.method);
  const realizedMetric=!taxResults.supported?'Method unsupported':!taxResults.sales.length?'No disposals':taxResults.completeCount===taxResults.sales.length?money(taxResults.totalGain):taxResults.completeCount?statusBadge(`Partial · ${money(taxResults.totalGain)}`,'warning'):'Incomplete';
  const realizedNote=!taxResults.supported?'Choose FIFO, LIFO or Average Cost':!taxResults.sales.length?'No Sell transactions recorded':`${taxResults.completeCount} of ${taxResults.sales.length} disposals fully priced and matched`;
  const holdingRows=portfolioHoldings.length?portfolioHoldings.map(item=>{
    const price=marketPriceFor(item.asset),value=price?price.price*item.qty:null;
    const allocation=value!==null&&marketValue>0?`${(value/marketValue*100).toFixed(1)}%`:'—';
    const sourceLabel=item.sources.join(', ');
    return `<tr><td><span class="asset-inline"><span class="coin-icon">${esc(item.asset.slice(0,1))}</span><span><b>${esc(item.asset)}</b><small>${esc(sourceLabel||'Tracked activity')}</small></span></span></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${price?money(price.price):'—'}</td><td>${value===null?'—':money(value)}</td><td>${allocation}</td></tr>`;
  }).join(''):'<tr><td colspan="5" class="empty-state">Add or import transactions to see estimated asset balances here.</td></tr>';
  const walletBalanceRows=db.wallets.length?db.wallets.map(wallet=>{
    const id=Number(wallet.id),network=walletProfileNetwork(wallet),software=walletSoftwareBalance(wallet),snapshot=walletApiBalanceSnapshot(wallet);
    const token=String(wallet.token||network?.nativeAsset||'').trim();
    const difference=snapshot?snapshot.balance-software.qty:null;
    const differenceLabel=snapshot?`${difference>0?'+':''}${quantity(difference)} ${esc(token)}`:'—';
    const varianceLabel=!snapshot?'—':!software.count?'N/A · no imported activity':software.qty===0?'N/A · software balance is zero':`${difference/Math.abs(software.qty)>0?'+':''}${(difference/Math.abs(software.qty)*100).toFixed(2)}% vs software`;
    return `<tr><td><b>${esc(wallet.name)}</b><small class="wallet-balance-detail">${esc(token)} · ${esc(network?.name||wallet.network)}</small></td><td>${quantity(software.qty)} ${esc(token)}${software.count?'':'<small class="wallet-balance-detail">No matching imported activity</small>'}</td><td><span id="overview-wallet-api-${id}">${snapshot?`${quantity(snapshot.balance)} ${esc(token)}`:'Not checked'}</span><small class="wallet-balance-detail" id="overview-wallet-status-${id}" aria-live="polite"></small></td><td><span class="wallet-balance-difference">${differenceLabel}</span><small class="wallet-balance-detail">${esc(varianceLabel)}</small></td><td><span id="overview-wallet-checked-${id}">${snapshot?`Checked ${new Date(snapshot.checkedAt).toLocaleString()}`:'Not checked yet'}</span></td><td><button class="btn alt" type="button" onclick="checkWalletApiBalance(${id})">Check on-chain</button></td></tr>`;
  }).join(''):'<tr><td colspan="6" class="empty-state">No wallet profiles yet. <a href="wallets.html">Add a wallet in Wallets →</a></td></tr>';
  const chartStart=new Date();chartStart.setDate(1);chartStart.setMonth(chartStart.getMonth()-5);
  const chartStartKey=`${chartStart.getFullYear()}-${String(chartStart.getMonth()+1).padStart(2,'0')}`;
  const rangeRows=filtered.filter(tx=>String(tx.date||'').slice(0,7)>=chartStartKey);
  const nowLabel=new Date().toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
  const currencies=['USD','PKR','EUR','GBP','CAD','AUD'];
  const reviewedCount=filtered.filter(tx=>tx.status==='Reviewed').length;
  const reconciledCount=filtered.filter(tx=>tx.reconciled===true).length;
  const postedCount=filtered.filter(tx=>journalStatus(tx).startsWith('Posted')).length;
  const reviewCount=filtered.length-reviewedCount;
  const reconciliationPercent=filtered.length?Math.round(reconciledCount/filtered.length*100):0;
  const rangeOptions=[['30d','Last 30 days'],['90d','Last 90 days'],['ytd','Year to date'],['all','All time']].map(([value,label])=>`<option value="${value}" ${dashboardRange===value?'selected':''}>${label}</option>`).join('');
  shell('Overview',`
    <section class="dashboard-toolbar card" id="overview">
      <div class="dashboard-intro"><span class="section-eyebrow">PORTFOLIO DASHBOARD</span><strong class="portfolio-name">${esc(db.settings.org)}</strong><span class="portfolio-caption">A clear view of your digital asset activity</span></div>
      <div class="dashboard-controls">
        <label>Reporting currency<select id="reportingCurrency" aria-label="Reporting currency">${currencies.map(currency=>`<option ${currency===db.settings.currency?'selected':''}>${currency}</option>`).join('')}</select></label>
        <label>Date range<select id="dashboardRange" aria-label="Dashboard date range">${rangeOptions}</select></label>
        <div class="as-of"><span>AS OF</span><strong>${nowLabel}</strong></div>
      </div>
    </section>
    <section class="portfolio-hero" aria-label="Portfolio value overview">
      <div class="portfolio-hero-main"><span class="portfolio-hero-label">ESTIMATED PORTFOLIO VALUE</span><strong class="portfolio-hero-value">${hasMarketValue?money(marketValue):'—'}</strong><span class="portfolio-hero-note">${esc(portfolioNote)}</span></div>
      <div class="portfolio-hero-side"><div><span>Tracked assets</span><strong>${portfolioHoldings.length}</strong></div><div><span>Priced assets</span><strong>${Math.max(0,portfolioHoldings.length-missingMarketPrices)} / ${portfolioHoldings.length}</strong></div><a href="pricing.html">Review market prices <span aria-hidden="true">→</span></a></div>
    </section>
    <div class="grid stats overview-stats">
      <section class="card metric-card"><span class="metric-label">Realized gain / loss</span><strong class="metric">${realizedMetric}</strong><span class="metric-note">${esc(realizedNote)}</span></section>
      <section class="card metric-card"><span class="metric-label">Transactions to review</span><strong class="metric">${reviewCount}</strong><span class="metric-note">${filtered.length} in selected period</span></section>
      <section class="card metric-card"><span class="metric-label">Reconciled activity</span><strong class="metric">${reconciledCount} <span class="metric-denominator">/ ${filtered.length}</span></strong><span class="metric-note">${reconciliationPercent}% of selected activity</span></section>
      <section class="card metric-card"><span class="metric-label">Posted to ledger</span><strong class="metric">${postedCount} <span class="metric-denominator">/ ${filtered.length}</span></strong><span class="metric-note">${filtered.length-postedCount} pending accounting review</span></section>
    </div>
    <section class="card dashboard-card overview-wallet-balances" id="wallet-balances">
      <div class="section-heading"><div><span class="section-eyebrow">WALLET RECONCILIATION</span><h2>Wallet balances</h2><p class="small">Software balance is calculated from imported activity. On-chain balance is the latest read-only network check.</p></div><div class="table-actions"><button class="btn alt" id="refreshAllWalletBalances" type="button" ${db.wallets.length?'':'disabled'} onclick="checkAllWalletApiBalances()">Refresh all</button><a class="subtle-link" href="wallets.html">Manage wallets →</a></div></div>
      <div class="tablewrap"><table class="dashboard-table"><thead><tr><th>WALLET / TOKEN</th><th>SOFTWARE BALANCE</th><th>ON-CHAIN BALANCE</th><th>DIFFERENCE / VARIANCE</th><th>LAST CHECK</th><th>ACTION</th></tr></thead><tbody>${walletBalanceRows}</tbody></table></div>
      <p class="chart-footnote">Difference is on-chain minus software. Variance is the signed difference as a percentage of the absolute software balance; it is unavailable without imported activity or when software balance is zero. Imported history may be incomplete.</p>
      <p class="small" id="overview-wallet-bulk-status" aria-live="polite"></p>
    </section>
    <section class="card dashboard-card holdings-card portfolio-holdings" id="assets">
      <div class="section-heading"><div><span class="section-eyebrow">ASSET ALLOCATION</span><h2>Portfolio holdings</h2><p class="small">Estimated net units and current value from recorded activity.</p></div><a class="subtle-link" href="assets.html">View all assets →</a></div>
      <div class="tablewrap"><table class="dashboard-table"><thead><tr><th>ASSET</th><th>QUANTITY</th><th>UNIT PRICE (${esc(db.settings.currency)})</th><th>EST. VALUE (${esc(db.settings.currency)})</th><th>ALLOCATION</th></tr></thead><tbody>${holdingRows}</tbody></table></div>
      <p class="chart-footnote">Prices use the latest quote fetched in Pricing. Unpriced assets and incomplete wallet history may make this estimate partial.</p>
    </section>
    <section class="card dashboard-card overview-cashflow" id="cashflow"><div class="section-heading"><div><span class="section-eyebrow">CASH FLOW</span><h2>Monthly movement</h2><p class="small">Recorded value in range · ${money(pricedActivity)} priced activity</p></div><div class="chart-legend"><span><i class="legend-dot inflow"></i>Inflow</span><span><i class="legend-dot outflow"></i>Outflow</span></div></div>${dashboardFlow(rangeRows)}<p class="chart-footnote">Only transactions with recorded prices are charted. Movement is not portfolio return.</p></section>
    <section class="card dashboard-card overview-health">
        <div class="section-heading"><div><span class="section-eyebrow">RECONCILIATION</span><h2>Activity status</h2><p class="small">Transactions in the selected date range.</p></div><a class="subtle-link" href="transactions.html">Review activity →</a></div>
        <div class="dashboard-progress" role="progressbar" aria-label="Reconciled transactions" aria-valuemin="0" aria-valuemax="${filtered.length}" aria-valuenow="${reconciledCount}"><span style="width:${reconciliationPercent}%"></span></div>
        <div class="dashboard-status-row"><span>${reconciledCount} reconciled</span><strong>${reviewCount} need review</strong></div>
        <div class="dashboard-status-row"><span>${postedCount} posted to ledger</span><strong>${filtered.length-postedCount} pending</strong></div>
    </section>
    <p class="data-caveat">Portfolio values are estimates from recorded quantities and the latest available prices. Realized results depend on complete transaction history, classifications, and selected cost-basis method. Review financial and tax reports before relying on them.</p>`);
  document.getElementById('dashboardRange').onchange=e=>{dashboardRange=e.target.value;render()};
  document.getElementById('reportingCurrency').onchange=e=>{db.settings.currency=e.target.value;save();render()};
}
// Wallet chooser: one box, shared by the Wallets and Transactions tabs.
const WALLET_VIEW_KEY='subledger-wallet-view',NO_WALLET='none';
const walletKeyCase=key=>/^solana:/i.test(key)?key:key.toLowerCase();
const walletProfileKey=wallet=>walletKeyCase(`${wallet.network}:${String(wallet.address||'').trim()}`);
// Every transaction belongs to exactly one key, so the wallet counts add up to the total.
function walletKeyFinder(){
  const cache=new Map();
  return tx=>{
    if(tx.accountId)return walletKeyCase(String(tx.accountId));
    if(!isWalletActivity(tx))return NO_WALLET;
    const name=String(tx.wallet||'').trim(),id=JSON.stringify([tx.source||'',name,tx.network||'',tx.chainId||'']);
    if(!cache.has(id)){
      const wallet=db.wallets.find(item=>{
        const network=walletProfileNetwork(item),address=String(item.address||'').trim();
        if(tx.network&&network&&tx.network!==network.name)return false;
        if(tx.chainId&&network?.chainId&&Number(tx.chainId)!==Number(network.chainId))return false;
        if(!name)return false;
        return (item.network==='solana'?name===address:name.toLowerCase()===address.toLowerCase())||name.toLowerCase()===String(item.name||'').trim().toLowerCase();
      });
      cache.set(id,wallet?walletProfileKey(wallet):`other:${String(tx.source||'').startsWith('exchange-')?tx.source:''}:${tx.network||''}:${name||tx.source}`.toLowerCase());
    }
    return cache.get(id);
  };
}
function walletChoices(){
  const choices=new Map(),keyOf=walletKeyFinder();
  // A coin profile names the wallet; token profiles of the same address share its entry.
  for(const wallet of [...db.wallets].sort((a,b)=>Boolean(a.tokenAddress)-Boolean(b.tokenAddress))){
    const key=walletProfileKey(wallet);
    if(!choices.has(key))choices.set(key,{key,kind:'wallet',name:wallet.name,detail:`${walletProfileNetwork(wallet)?.name||wallet.network} · ${shortAddress(wallet.address)}`,title:wallet.address,count:0});
  }
  for(const sync of db.walletSyncs){
    const network=syncNetwork(sync);if(!network)continue;
    const key=walletKeyCase(`${network.id}:${sync.address}`);
    if(!choices.has(key))choices.set(key,{key,kind:'wallet',name:shortAddress(sync.address),detail:network.name,title:sync.address,count:0});
  }
  for(const tx of db.transactions){
    const key=keyOf(tx);
    if(!choices.has(key)){
      const exchange=String(tx.source||'').startsWith('exchange-')||key.startsWith('exchange:');
      choices.set(key,key===NO_WALLET?{key,kind:'none',name:'No wallet',detail:'Entered without a wallet',title:'',count:0}
        :{key,kind:exchange?'exchange':'wallet',name:exchange?String(tx.wallet||walletSourceName(tx)):tx.network&&tx.wallet?shortAddress(tx.wallet):walletSourceName(tx),detail:exchange?'Exchange':tx.network||'Wallet',title:String(tx.wallet||''),count:0});
    }
    choices.get(key).count++;
  }
  const order={wallet:0,exchange:1,none:2};
  return [...choices.values()].sort((a,b)=>order[a.kind]-order[b.kind]);
}
// The chosen wallet is remembered for this browser tab, so both pages show the same one.
function chosenWallet(choices){
  const key=sessionStorage.getItem(WALLET_VIEW_KEY);
  return choices.find(choice=>choice.key===key)||null;
}
function transactionsOfWallet(rows,choice){
  if(!choice)return rows;
  const keyOf=walletKeyFinder();
  return rows.filter(tx=>keyOf(tx)===choice.key);
}
function walletChooserHtml(choices,chosen,total){
  const count=(kind,word)=>{const n=choices.filter(choice=>choice.kind===kind).length;return n||kind==='wallet'?`${n} ${word}${n===1?'':'s'}`:''};
  const card=(index,name,detail,number,active,title='')=>`<button type="button" class="wallet-choice${active?' active':''}" aria-pressed="${active}" data-wallet-index="${index}" title="${esc(title)}" onclick="chooseWalletView(this)"><b>${esc(name)}</b><small>${esc(detail)}</small><span>${number.toLocaleString('en-US')} transaction${number===1?'':'s'}</span></button>`;
  return `<section class="card wallet-chooser" aria-label="Choose a wallet"><div class="head"><div><h2>Choose a wallet</h2><div class="small">You have <b>${[count('wallet','wallet'),count('exchange','exchange')].filter(Boolean).join(' and ')}</b> in your subledger. Click one to see only its transactions.</div></div></div>
  <div class="wallet-choices">${card(-1,'All wallets',page==='wallets'?'Wallet and exchange activity':'Every transaction',total,!chosen)}${choices.map((choice,index)=>card(index,choice.name,choice.detail,choice.count,choice===chosen,choice.title)).join('')}</div></section>`;
}
function chooseWalletView(button){
  const choice=button?walletChoices().filter(item=>page!=='wallets'||item.kind!=='none')[Number(button.dataset.walletIndex)]:null;
  if(choice)sessionStorage.setItem(WALLET_VIEW_KEY,choice.key);else sessionStorage.removeItem(WALLET_VIEW_KEY);
  // Redraw for the new wallet, keeping the other filters as they were.
  const filters=[...document.querySelectorAll('.filter-grid input,.filter-grid select')].filter(el=>el.value).map(el=>[el.id,el.value]);
  render();
  let last=null;
  for(const[id,value]of filters){
    const el=document.getElementById(id);
    if(el&&(el.tagName!=='SELECT'||[...el.options].some(option=>option.value===value))){el.value=value;last=el}
  }
  last?.dispatchEvent(new Event('input'));
  if(page==='wallets'&&button)document.getElementById('walletActivity')?.scrollIntoView({behavior:'smooth',block:'start'});
  else document.querySelector('.wallet-choice.active')?.focus({preventScroll:true});
}
function transactions(){
  const choices=walletChoices(),chosen=chosenWallet(choices),scoped=transactionsOfWallet(db.transactions,chosen);
  const countFor=tab=>{
    if(tab==='review')return scoped.filter(t=>t.status==='Needs review').length;
    if(tab==='priced')return scoped.filter(t=>Number(t.price)>0).length;
    if(tab==='unpriced')return scoped.filter(t=>!(Number(t.price)>0)).length;
    return scoped.length;
  };
  const tabs=[
    ['all','All transactions'],
    ['review','Needs review'],
    ['priced','Priced'],
    ['unpriced','Unpriced']
  ];
  const filteredByTab=()=>{
    if(transactionTab==='review')return scoped.filter(t=>t.status==='Needs review');
    if(transactionTab==='priced')return scoped.filter(t=>Number(t.price)>0);
    if(transactionTab==='unpriced')return scoped.filter(t=>!(Number(t.price)>0));
    return scoped;
  };
  const transactionIndexByReference=new Map(db.transactions.map((tx,index)=>[tx,index]));
  const selectedTransactionIndices=new Set();
  let visibleTransactions=[];
  const assetOptions=[...new Set(scoped.map(tx=>String(tx.asset||'').trim().toUpperCase()).filter(Boolean))].sort();
  const typeOptions=[...new Set(scoped.map(tx=>String(tx.type||'').trim()).filter(Boolean))].sort();
  const categoryOptions=[...new Set(scoped.map(transactionCategory))].sort();
  shell('Transactions',`${walletChooserHtml(choices,chosen,db.transactions.length)}<section class="card"><div class="head"><div><h2>${chosen?`Transactions of ${esc(chosen.name)}`:'Transaction register'}</h2><div class="small">Add, review, categorize, and manually reconcile records against your records.</div></div><div class="row"><button class="btn" onclick="add()">+ Add</button></div></div>
  <nav class="transaction-tabs" aria-label="Transaction sections">${tabs.map(([tab,label])=>`<button type="button" class="${transactionTab===tab?'active':''}" onclick="setTransactionTab('${tab}')">${esc(label)} <span>${countFor(tab)}</span></button>`).join('')}</nav>
  <div class="filter-grid"><label>Search<input id="transactionSearch" placeholder="Asset, type, date"></label><label>Wallet address<input id="transactionWalletAddress" placeholder="Paste full or partial address" autocomplete="off"></label><label>Asset<select id="transactionAsset"><option value="">All assets</option>${assetOptions.map(asset=>`<option value="${esc(asset)}">${esc(asset)}</option>`).join('')}</select></label><label>Type<select id="transactionType"><option value="">All types</option>${typeOptions.map(type=>`<option value="${esc(type)}">${esc(type)}</option>`).join('')}</select></label><label>Category<select id="transactionCategoryFilter"><option value="">All categories</option>${categoryOptions.map(category=>`<option value="${esc(category)}">${esc(category)}</option>`).join('')}</select></label><label>Review status<select id="transactionStatus"><option value="">All statuses</option><option>Needs review</option><option>Reviewed</option></select></label><label>Reconciliation<select id="transactionReconciliation"><option value="">All</option><option value="yes">Reconciled</option><option value="no">Not reconciled</option></select></label><label>From date<input id="transactionFrom" type="date"></label><label>To date<input id="transactionTo" type="date"></label></div>
  <p id="transactionSummary" class="small" aria-live="polite"></p><div class="transaction-bulk-toolbar" role="group" aria-label="Bulk reconciliation"><label class="transaction-select-all"><input id="selectAllTransactions" type="checkbox">Select all shown</label><span id="transactionSelectionCount" class="small" aria-live="polite">0 selected</span><span class="transaction-selection-scope small">Selection applies to the current tab and filters.</span><button id="clearTransactionSelection" class="btn alt" type="button" disabled>Clear selection</button><button id="reconcileSelectedTransactions" class="btn" type="button" disabled>Reconcile selected</button><span id="transactionBulkStatus" class="small transaction-selection-status" aria-live="polite"></span></div><div id="table"></div></section>`);
  const updateSelectionControls=()=>{
    const count=selectedTransactionIndices.size;
    const selectAll=document.getElementById('selectAllTransactions');
    const clear=document.getElementById('clearTransactionSelection');
    const reconcile=document.getElementById('reconcileSelectedTransactions');
    const allSelected=visibleTransactions.length>0&&visibleTransactions.every(tx=>selectedTransactionIndices.has(transactionIndexByReference.get(tx)));
    const someSelected=visibleTransactions.some(tx=>selectedTransactionIndices.has(transactionIndexByReference.get(tx)));
    selectAll.checked=allSelected;
    selectAll.indeterminate=someSelected&&!allSelected;
    selectAll.disabled=!visibleTransactions.length;
    document.getElementById('transactionSelectionCount').textContent=`${count} selected`;
    clear.disabled=count===0;
    reconcile.disabled=!visibleTransactions.some(tx=>selectedTransactionIndices.has(transactionIndexByReference.get(tx))&&tx.reconciled!==true);
  };
  const updateTable=()=>{
    const query=document.getElementById('transactionSearch').value.trim().toLowerCase();
    const walletAddress=document.getElementById('transactionWalletAddress').value.trim().toLowerCase();
    const asset=document.getElementById('transactionAsset').value;
    const type=document.getElementById('transactionType').value;
    const category=document.getElementById('transactionCategoryFilter').value;
    const status=document.getElementById('transactionStatus').value;
    const reconciliation=document.getElementById('transactionReconciliation').value;
    const from=document.getElementById('transactionFrom').value;
    const to=document.getElementById('transactionTo').value;
    const results=filteredByTab().filter(tx=>{
      const haystack=[tx.asset,tx.type,transactionCategory(tx),tx.date,tx.wallet,tx.source].join(' ').toLowerCase();
      const walletFields=[tx.wallet,tx.from,tx.to].map(value=>String(value||'').trim().toLowerCase());
      return (!query||haystack.includes(query))&&
        (!walletAddress||walletFields.some(value=>value.includes(walletAddress)))&&
        (!asset||String(tx.asset||'').toUpperCase()===asset)&&
        (!type||tx.type===type)&&
        (!category||transactionCategory(tx)===category)&&
        (!status||tx.status===status)&&
        (!reconciliation||(reconciliation==='yes'?tx.reconciled===true:tx.reconciled!==true))&&
        (!from||String(tx.date||'')>=from)&&
        (!to||String(tx.date||'')<=to);
    }).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const visibleIndices=new Set(results.map(tx=>transactionIndexByReference.get(tx)));
    for(const index of selectedTransactionIndices)if(!visibleIndices.has(index))selectedTransactionIndices.delete(index);
    visibleTransactions=results;
    document.getElementById('table').innerHTML=table(results,true,transactionIndexByReference);
    document.querySelectorAll('.transaction-select').forEach(input=>{input.checked=selectedTransactionIndices.has(Number(input.dataset.transactionIndex))});
    document.getElementById('transactionSummary').textContent=`Showing ${results.length} of ${filteredByTab().length} transactions in this section${chosen?` for ${chosen.name}`:''}.`;
    updateSelectionControls();
  };
  document.getElementById('table').addEventListener('change',event=>{
    const input=event.target.closest('.transaction-select');
    if(!input)return;
    const index=Number(input.dataset.transactionIndex);
    if(input.checked)selectedTransactionIndices.add(index);else selectedTransactionIndices.delete(index);
    document.getElementById('transactionBulkStatus').textContent='';
    updateSelectionControls();
  });
  document.getElementById('selectAllTransactions').addEventListener('change',event=>{
    for(const tx of visibleTransactions){
      const index=transactionIndexByReference.get(tx);
      if(event.currentTarget.checked)selectedTransactionIndices.add(index);else selectedTransactionIndices.delete(index);
    }
    document.getElementById('transactionBulkStatus').textContent='';
    updateTable();
  });
  document.getElementById('clearTransactionSelection').addEventListener('click',()=>{
    selectedTransactionIndices.clear();
    document.getElementById('transactionBulkStatus').textContent='';
    updateTable();
  });
  document.getElementById('reconcileSelectedTransactions').addEventListener('click',()=>{
    const targets=Array.from(selectedTransactionIndices,index=>db.transactions[index]).filter(tx=>tx&&tx.reconciled!==true);
    if(!targets.length)return;
    if(!confirm(`Mark ${targets.length} selected transaction${targets.length===1?'':'s'} as reconciled? Continue only if you have checked them against your records.`))return;
    const reconciledAt=new Date().toISOString();
    targets.forEach(tx=>{tx.reconciled=true;tx.reconciledAt=reconciledAt});
    selectedTransactionIndices.clear();
    save();
    updateTable();
    document.getElementById('transactionBulkStatus').textContent=`Marked ${targets.length} transaction${targets.length===1?'':'s'} as reconciled.`;
  });
  ['transactionSearch','transactionWalletAddress','transactionAsset','transactionType','transactionCategoryFilter','transactionStatus','transactionReconciliation','transactionFrom','transactionTo'].forEach(id=>{
    document.getElementById(id).addEventListener('input',updateTable);
    document.getElementById(id).addEventListener('change',updateTable);
  });
  updateTable();
}
function setTransactionTab(tab){
  if(!['all','review','priced','unpriced'].includes(tab))return;
  transactionTab=tab;
  render();
}

function parseCSV(text){
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i],n=text[i+1];
    if(c==='"'&&quoted&&n==='"'){cell+='"';i++}
    else if(c==='"'){quoted=!quoted}
    else if(c===','&&!quoted){row.push(cell);cell=''}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&n==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell=''}
    else cell+=c;
  }
  row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
  if(rows.length<2)throw Error('The CSV appears to be empty.');
  const headers=rows.shift().map(h=>h.trim().toLowerCase().replace(/[^a-z0-9]/g,''));
  return rows.map(r=>Object.fromEntries(headers.map((h,i)=>[h,(r[i]||'').trim()])));
}
function pick(o,names){for(const n of names){if(o[n]!==undefined&&o[n]!=='')return o[n]}return ''}
function dateFromAny(v){if(!v)return new Date().toISOString().slice(0,10);if(/^\d{10,13}$/.test(v)){let x=Number(v);if(v.length===13)x=Math.floor(x/1000);return new Date(x*1000).toISOString().slice(0,10)}let d=new Date(v);return isNaN(d)?String(v).slice(0,10):d.toISOString().slice(0,10)}
function importFingerprint(tx){
  const hash=String(tx.txHash||'').trim().toLowerCase();
  const source=String(tx.source||'import').toLowerCase();
  const asset=String(tx.asset||'').trim().toUpperCase();
  const event=tx.logIndex??tx.traceId??tx.eventIndex??'';
  if(hash)return `${source}:${hash}:${event}:${asset}`;
  // Hashless CSV rows must not all collapse into one duplicate.
  return `${source}:nohash:${tx.date||''}:${asset}:${tx.type||''}:${tx.qty??''}:${tx.from||''}:${tx.to||''}:${tx.notes||''}`;
}
function addImported(tx){
  const key=tx.sourceKey||importFingerprint(tx);
  if(db.transactions.some(t=>String(t.sourceKey||'')===key))return false;
  db.transactions.push({...tx,category:tx.category||defaultCategory(tx.type),reconciled:false,id:Date.now()+Math.floor(Math.random()*100000),sourceKey:key,status:'Needs review'});
  return true;
}
function priceQuote(currency){
  const quote=String(currency||'').toUpperCase();
  return ['USD','PKR','EUR','GBP','CAD','AUD'].includes(quote)?quote:'';
}
function binanceBaseAsset(asset){
  const ticker=String(asset||'').normalize('NFC').trim().toUpperCase();
  const custom=db.settings.binanceSymbols||{};
  const base=String(custom[ticker]||ticker).toUpperCase();
  if(!custom[ticker]&&/[^\x00-\x7f]/.test(ticker)){
    const characters=[...new Set([...ticker].filter(character=>character.codePointAt(0)>0x7f).map(character=>`U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')}`))];
    throw Error(`Ticker contains non-ASCII/lookalike characters (${characters.join(', ')}). Verify its token contract before adding an exact ticker mapping; it is not assumed to be ETH.`);
  }
  if(!/^[A-Z0-9]{2,20}$/.test(base))throw Error(`No Binance base-asset symbol configured for ${ticker}. Add an exact ${ticker}=BINANCE_SYMBOL mapping in Pricing only after verifying the asset.`);
  return base;
}
async function binanceJson(path,params){
  const url=new URL(`https://api.binance.com/api/v3/${path}`);
  Object.entries(params||{}).forEach(([key,value])=>url.searchParams.set(key,String(value)));
  const response=await fetch(url.toString());
  const data=await response.json();
  if(!response.ok){
    const error=Error(`Binance request failed: ${data.msg||`HTTP ${response.status}`}`);
    error.binanceCode=data.code;
    throw error;
  }
  return data;
}
function binanceDateMillis(date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||'')))throw Error(`Invalid transaction date: ${date}`);
  const value=Date.parse(`${date}T00:00:00Z`);
  if(!Number.isFinite(value)||new Date(value).toISOString().slice(0,10)!==date)throw Error(`Invalid transaction date: ${date}`);
  if(value>Date.now())throw Error(`Cannot fetch a historical price for future date ${date}`);
  return value;
}
function binanceInvalidPair(error){
  return error?.binanceCode===-1121;
}
async function firstBinancePair(symbols,fetchPrice){
  const failures=[];
  for(const symbol of [...new Set(symbols)]){
    try{return{symbol,prices:await fetchPrice(symbol)}}
    catch(error){
      if(!binanceInvalidPair(error))throw error;
      failures.push(symbol);
    }
  }
  const error=Error(`No Binance spot pair found (${failures.join(', ')}).`);
  error.noBinancePair=true;
  throw error;
}
function binanceDateRange(dates){
  let start=Infinity,end=-Infinity;
  for(const date of dates){
    const value=binanceDateMillis(date);
    start=Math.min(start,value);
    end=Math.max(end,value);
  }
  return{start,end:end+86400000-1};
}
async function binanceHistoricalPair(symbol,range){
  const day=86400000,prices=new Map();
  for(let start=range.start;start<=range.end;){
    const end=Math.min(range.end,start+1000*day-1);
    const rows=await binanceJson('klines',{symbol,interval:'1d',startTime:start,endTime:end,limit:1000});
    if(!Array.isArray(rows))throw Error(`Binance returned invalid daily candles for ${symbol}.`);
    for(const row of rows){
      const timestamp=Number(row?.[0]),price=Number(row?.[4]);
      if(Number.isFinite(timestamp)&&Number.isFinite(price)&&price>0)prices.set(new Date(timestamp).toISOString().slice(0,10),price);
    }
    start=end+1;
  }
  return prices;
}
async function binanceCurrentPair(symbol){
  const data=await binanceJson('ticker/price',{symbol});
  const price=Number(data.price);
  if(!Number.isFinite(price)||price<=0)throw Error(`Binance returned no valid current price for ${symbol}.`);
  return price;
}
async function binanceHistoricalPrices(asset,dates,currency){
  const quote=priceQuote(currency);
  if(!quote)throw Error(`Binance pricing does not support ${currency}. Choose USD, PKR, EUR, GBP, CAD or AUD in Settings.`);
  const base=binanceBaseAsset(asset),range=binanceDateRange(dates);
  if(base===quote)return new Map(dates.map(date=>[date,{price:1,symbol:`${base} (same currency)`}]));
  if(quote==='USD'){
    if(base==='USDT'||base==='USD')return new Map(dates.map(date=>[date,{price:1,symbol:`${base} (USD peg)`}]));
    const result=await firstBinancePair([`${base}USDT`,`${base}USDC`,`${base}FDUSD`],symbol=>binanceHistoricalPair(symbol,range));
    return new Map([...result.prices].map(([date,price])=>[date,{price,symbol:result.symbol}]));
  }
  try{
    const direct=await firstBinancePair([`${base}${quote}`],symbol=>binanceHistoricalPair(symbol,range));
    return new Map([...direct.prices].map(([date,price])=>[date,{price,symbol:direct.symbol}]));
  }catch(error){
    if(!error.noBinancePair)throw error;
  }
  const baseResult=base==='USD'||base==='USDT'
    ?{symbol:`${base} (USD peg)`,prices:new Map(dates.map(date=>[date,1]))}
    :await firstBinancePair([`${base}USDT`,`${base}USDC`],symbol=>binanceHistoricalPair(symbol,range));
  let quoteResult,quoteIsInverse=false;
  try{quoteResult=await firstBinancePair([`${quote}USDT`],symbol=>binanceHistoricalPair(symbol,range))}
  catch(error){
    if(!error.noBinancePair)throw error;
    quoteResult=await firstBinancePair([`USDT${quote}`],symbol=>binanceHistoricalPair(symbol,range));
    quoteIsInverse=true;
  }
  const result=new Map();
  for(const date of dates){
    const basePrice=baseResult.prices.get(date),quotePrice=quoteResult.prices.get(date);
    if(Number.isFinite(basePrice)&&Number.isFinite(quotePrice)&&quotePrice>0){
      result.set(date,{price:quoteIsInverse?basePrice*quotePrice:basePrice/quotePrice,symbol:`${baseResult.symbol} / ${quoteResult.symbol}`});
    }
  }
  return result;
}
async function binanceCurrentPrice(asset,currency){
  const quote=priceQuote(currency);
  if(!quote)throw Error(`Binance pricing does not support ${currency}. Choose USD, PKR, EUR, GBP, CAD or AUD in Settings.`);
  const base=binanceBaseAsset(asset);
  if(base===quote||((base==='USD'||base==='USDT')&&quote==='USD'))return{price:1,symbol:`${base} (USD peg)`};
  if(quote==='USD'){
    const result=await firstBinancePair([`${base}USDT`,`${base}USDC`,`${base}FDUSD`],binanceCurrentPair);
    return{price:result.prices,symbol:result.symbol};
  }
  try{
    const direct=await firstBinancePair([`${base}${quote}`],binanceCurrentPair);
    return{price:direct.prices,symbol:direct.symbol};
  }catch(error){
    if(!error.noBinancePair)throw error;
  }
  const baseResult=(base==='USD'||base==='USDT')
    ?{symbol:`${base} (USD peg)`,prices:1}
    :await firstBinancePair([`${base}USDT`,`${base}USDC`],binanceCurrentPair);
  let quoteResult,quoteIsInverse=false;
  try{quoteResult=await firstBinancePair([`${quote}USDT`],binanceCurrentPair)}
  catch(error){
    if(!error.noBinancePair)throw error;
    quoteResult=await firstBinancePair([`USDT${quote}`],binanceCurrentPair);
    quoteIsInverse=true;
  }
  return{price:quoteIsInverse?baseResult.prices*quoteResult.prices:baseResult.prices/quoteResult.prices,symbol:`${baseResult.symbol} / ${quoteResult.symbol}`};
}
function saveBinanceSymbols(){
  const input=document.getElementById('binanceSymbols'),status=document.getElementById('binanceSymbolStatus');
  const mappings={};
  try{
    for(const entry of input.value.split(/[,\n;]/).map(value=>value.trim()).filter(Boolean)){
      const match=entry.match(/^([^=]{1,100})\s*=\s*([A-Z0-9]{2,20})$/i);
      if(!match)throw Error(`Invalid mapping "${entry}". Use an exact asset ticker=BINANCE_SYMBOL.`);
      const ticker=match[1].normalize('NFC').trim().toUpperCase();
      if(!ticker||/[\u0000-\u001f]/.test(ticker))throw Error(`Invalid asset ticker in mapping "${entry}".`);
      mappings[ticker]=match[2].toUpperCase();
    }
    db.settings.binanceSymbols=mappings;save();
    status.textContent=`Saved ${Object.keys(mappings).length} custom Binance symbol mapping${Object.keys(mappings).length===1?'':'s'}.`;
  }catch(error){status.textContent=error.message}
}
function priceFailureText(failures){
  return failures.length?` Could not price ${failures.slice(0,4).join('; ')}${failures.length>4?`; and ${failures.length-4} more`:''}.`:'';
}
async function priceMissingTransactions(transactions,onProgress=()=>{}){
  const missing=transactions.filter(tx=>!(Number(tx.price)>0)&&!tx.spam);
  const groups=new Map();
  for(const tx of missing){
    const asset=String(tx.asset||'').trim().toUpperCase();
    if(!groups.has(asset))groups.set(asset,new Set());
    groups.get(asset).add(tx.date);
  }
  const prices=new Map(),failures=[];
  let completed=0;
  for(const [asset,dateSet] of groups){
    const dates=[...dateSet];
    onProgress(`Fetching Binance daily prices ${completed+1}/${groups.size} (${asset})...`);
    try{
      const result=await binanceHistoricalPrices(asset,dates,db.settings.currency);
      for(const date of dates){
        const record=result.get(date);
        if(record)prices.set(`${asset}|${date}`,record);
        else failures.push(`${asset} (${date}): no Binance daily candle for that date`);
      }
    }catch(error){
      for(const date of dates)failures.push(`${asset} (${date}): ${error.message}`);
    }
    completed++;
    if(completed<groups.size)await new Promise(resolve=>setTimeout(resolve,100));
  }
  let updated=0;const newlyPriced=[];
  for(const tx of missing){
    const record=prices.get(`${String(tx.asset||'').trim().toUpperCase()}|${tx.date}`);
    if(record){
      tx.price=record.price;
      tx.priceSource=`Binance historical daily close (${record.symbol}, UTC)`;
      tx.priceCurrency=db.settings.currency;
      newlyPriced.push(tx);
      updated++;
    }
  }
  postPendingTransactions(newlyPriced);
  if(updated)save();
  return{attempted:missing.length,updated,failures};
}
function autoPriceMessage(result){
  if(!result.attempted)return'No new transactions needed a Binance price.';
  return`Binance auto-pricing: ${result.updated} of ${result.attempted} transaction${result.attempted===1?'':'s'} priced in ${db.settings.currency}.${priceFailureText(result.failures)}`;
}
async function updateImportedPrices(transactions,statusId,completionMessage){
  const result=await priceMissingTransactions(transactions,message=>{
    const status=document.getElementById(statusId);
    if(status)status.textContent=`${completionMessage} ${message}`;
  });
  render();
  const status=document.getElementById(statusId);
  if(status)status.textContent=`${completionMessage} ${autoPriceMessage(result)}`;
}
async function fetchLivePrices(){
  const status=document.getElementById('livePriceStatus');
  const holdings=dashboardHoldings().filter(item=>Math.abs(item.qty)>1e-10);
  if(!holdings.length){status.textContent='No estimated holdings to price.';return}
  const quote=priceQuote(db.settings.currency);
  if(!quote){status.textContent=`Binance does not support ${db.settings.currency} as a quote currency.`;return}
  const failures=[];let updated=0;
  db.marketPrices=db.marketPrices||{};
  for(let i=0;i<holdings.length;i++){
    const item=holdings[i];
    status.textContent=`Fetching Binance live prices ${i+1}/${holdings.length} (${item.asset})...`;
    try{
      const record=await binanceCurrentPrice(item.asset,db.settings.currency);
      db.marketPrices[item.asset]={source:'Binance',symbol:record.symbol,price:record.price,currency:db.settings.currency,lastUpdatedAt:new Date().toISOString()};
      updated++;
    }catch(error){failures.push(`${item.asset}: ${error.message}`)}
    if(i+1<holdings.length)await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(updated)save();
  const message=`Updated ${updated} Binance live price${updated===1?'':'s'} in ${db.settings.currency}.${priceFailureText(failures)}`;
  render();
  document.getElementById('livePriceStatus').textContent=message;
}
async function fetchMissingPrices(){
  const result=await priceMissingTransactions(db.transactions,message=>{
    const status=document.getElementById('priceStatus');
    if(status)status.textContent=message;
  });
  const message=result.attempted?`Priced ${result.updated} transaction${result.updated===1?'':'s'} in ${db.settings.currency}.${priceFailureText(result.failures)}`:'No transactions with missing prices.';
  render();
  document.getElementById('priceStatus').textContent=message;
}
// Book normalized on-chain records for one wallet. A record is skipped when it is already in the books under
// the same key, or when the same movement was booked from another source (block-explorer CSV versus API sync,
// which number token events differently). Saves everything or nothing.
function bookWalletHistory(address,chainId,fetched,extra={}){
  const network=WalletSync.networkByChain(chainId);
  const savedBefore=localStorage.getItem(KEY);
  const accountId=`${network.id}:${String(address).toLowerCase()}`;
  const keys=new Set(db.transactions.map(tx=>String(tx.sourceKey||'')));
  const movements=new Map();
  for(const tx of db.transactions)if(tx.accountId===accountId&&tx.txHash){const key=WalletSync.movementKey(tx);movements.set(key,(movements.get(key)||0)+1)}
  const take=key=>{const count=movements.get(key)||0;if(count>0){movements.set(key,count-1);return true}return false};
  const fresh=[];let already=0;
  for(const record of fetched.records){if(keys.has(record.sourceKey)){take(WalletSync.movementKey(record));already++}else fresh.push(record)}
  const start=db.transactions.length;let added=0;
  for(const record of fresh){if(take(WalletSync.movementKey(record))){already++;continue}if(addImported(record)){added++;keys.add(record.sourceKey)}else already++}
  const imported=db.transactions.slice(start);
  postPendingTransactions(imported);
  const id=syncId(chainId,address);
  let sync=syncRecord(id);
  if(!sync){sync={id,address,chainId:Number(chainId),network:network.name,createdAt:new Date().toISOString()};db.walletSyncs.push(sync)}
  Object.assign(sync,{address,datasetCounts:fetched.datasetCounts,stats:fetched.stats,zeroValueByContract:fetched.zeroValueByContract,poisoning:mergePoisoning(sync.poisoning,fetched.poisoning),lastAdded:added,lastAlready:already},extra);
  if(!db.wallets.some(wallet=>wallet.network===network.id&&String(wallet.address).toLowerCase()===String(address).toLowerCase()&&!wallet.tokenAddress)){
    const walletId=Math.max(0,...db.wallets.map(wallet=>Number(wallet.id)||0))+1;
    db.wallets.push({id:walletId,name:`${network.name} ${address.slice(0,6)}…${address.slice(-4)}`,token:network.nativeAsset,network:network.id,address,tokenAddress:'',decimals:18});
  }
  try{save()}catch(error){
    // Browser storage (about 5 MB) is full: undo completely instead of leaving a partial import.
    db=JSON.parse(savedBefore||'null')||JSON.parse(JSON.stringify(seed));
    for(const name of ['journalEntries','wallets','walletSyncs','hiddenTokens','trustedTokens'])if(!Array.isArray(db[name]))db[name]=[];
    throw Error(`This wallet has ${fetched.records.length} records, more than this browser can store (about 5 MB for the whole workspace). Nothing was saved. Remove fake tokens or old data first, or use the server version of the subledger for large wallets.`);
  }
  return {added,already,imported,sync,id};
}
const explorerCsvState={files:[]};
const csvFileId=file=>`${file.name}|${file.size}|${file.lastModified}`;
const csvNetworkBySymbol={BNB:56,POL:137,MATIC:137,AVAX:43114};
function setExplorerCsvStatus(html,tone=''){explorerCsvState.message=html;explorerCsvState.tone=tone;const el=document.getElementById('explorerCsvStatus');if(el){el.className=`sync-message ${tone}`;el.innerHTML=html}}
function explorerCsvFileRow(file,index){
  const count=file.kind?(file.total===0?'Empty: no transfers':`${file.rows.length} row${file.rows.length===1?'':'s'}`):'Skipped';
  const note=file.kind&&file.noContract?` <small>${file.noContract} row${file.noContract===1?'':'s'} without a token contract were skipped: export from the wallet's Token Transfers tab</small>`:'';
  const other=file.otherWallet?` <small>Belongs to another wallet, ${esc(shortAddress(file.wallet))}: it will not be imported with this one</small>`:'';
  return `<li class="${file.kind&&!file.otherWallet?'done':'bad'}"><span title="${esc(file.name)}">${esc(file.name)}</span><span>${esc(file.label)}${note}${other}</span><b>${file.otherWallet?'Other wallet':count}</b><button type="button" class="link-button" onclick="removeExplorerCsvFile(${index})" aria-label="Remove ${esc(file.name)}">Remove</button></li>`;
}
function renderExplorerCsvFiles(){
  const list=document.getElementById('explorerCsvFiles');if(!list)return;
  list.innerHTML=explorerCsvState.files.map(explorerCsvFileRow).join('');
}
function removeExplorerCsvFile(index){explorerCsvState.files.splice(index,1);renderExplorerCsvFiles();checkExplorerCsvFiles()}
// Files picked in several goes are kept together; picking the same file again replaces it.
async function previewExplorerCsv(){
  const input=document.getElementById('explorerCsv');
  const files=[...(input?.files||[])];
  for(const file of files){
    let parsed;
    try{parsed=WalletSync.parseExplorerCsv(await file.text())}catch(error){parsed={kind:null,label:'Could not read this file',rows:[]}}
    const entry={id:csvFileId(file),name:file.name,...parsed};
    entry.wallet=WalletSync.csvFileWallet(entry);
    const at=explorerCsvState.files.findIndex(item=>item.id===entry.id||item.name===entry.name);
    if(at>=0)explorerCsvState.files[at]=entry;else explorerCsvState.files.push(entry);
  }
  if(input)input.value='';
  checkExplorerCsvFiles();
}
// ---- Which wallet the CSV files go into: one of the saved wallets, or a new one ----
// Saved wallets that a block-explorer export can belong to (EVM network coin profiles).
function csvEvmWallets(){
  return db.wallets.filter(wallet=>!wallet.tokenAddress&&WalletSync.NETWORKS.some(network=>network.id===wallet.network)&&/^0x[a-fA-F0-9]{40}$/.test(wallet.address||''));
}
function csvWalletNetwork(wallet){return WalletSync.NETWORKS.find(network=>network.id===wallet.network)}
function csvWalletTxCount(wallet){const account=`${wallet.network}:${String(wallet.address).toLowerCase()}`;return db.transactions.filter(tx=>tx.accountId===account).length}
function csvSelectedWallet(){
  const target=explorerCsvState.target;
  return target&&target!=='new'?csvEvmWallets().find(wallet=>String(wallet.id)===String(target))||null:null;
}
// The wallet most of the chosen files belong to.
function csvFilesWallet(){
  const weight={};
  for(const file of explorerCsvState.files)if(file.kind&&file.wallet)weight[file.wallet]=(weight[file.wallet]||0)+Math.max(1,file.rows.length);
  return Object.entries(weight).sort((a,b)=>b[1]-a[1])[0]?.[0]||'';
}
// The address the files are imported for: the chosen wallet's, or the new wallet's.
function explorerCsvTarget(){
  const chosen=csvSelectedWallet();
  if(chosen)return chosen.address.toLowerCase();
  const typed=String(explorerCsvState.wallet||'').trim().toLowerCase();
  return /^0x[a-f0-9]{40}$/.test(typed)?typed:csvFilesWallet();
}
// Until the person picks a wallet themselves, follow the files: their saved wallet if there is one, else a new wallet.
function autoPickCsvWallet(){
  if(explorerCsvState.locked||!explorerCsvState.files.length)return false;
  const address=csvFilesWallet();if(!address)return false;
  const symbol=explorerCsvState.files.filter(file=>file.kind&&file.wallet===address).map(file=>file.nativeSymbol).find(Boolean);
  const chainId=symbol&&csvNetworkBySymbol[symbol]?csvNetworkBySymbol[symbol]:1;
  const matches=csvEvmWallets().filter(wallet=>wallet.address.toLowerCase()===address);
  const match=matches.find(wallet=>csvWalletNetwork(wallet)?.chainId===chainId)||matches[0];
  const before=JSON.stringify([explorerCsvState.target,explorerCsvState.wallet,explorerCsvState.chainId]);
  if(match){explorerCsvState.target=String(match.id)}
  else{explorerCsvState.target='new';explorerCsvState.wallet=address;explorerCsvState.chainId=String(chainId)}
  return before!==JSON.stringify([explorerCsvState.target,explorerCsvState.wallet,explorerCsvState.chainId]);
}
function csvWalletPickHtml(){
  const wallets=csvEvmWallets();
  if(explorerCsvState.target===undefined)explorerCsvState.target=wallets.length?String(wallets[0].id):'new';
  const chosen=csvSelectedWallet();
  if(!chosen)explorerCsvState.target='new';
  const options=wallets.map(wallet=>{const network=csvWalletNetwork(wallet),count=csvWalletTxCount(wallet);return `<option value="${wallet.id}" ${chosen&&chosen.id===wallet.id?'selected':''}>${esc(wallet.name||'Unnamed wallet')} · ${esc(shortAddress(wallet.address))} · ${esc(network.name)} · ${count} transaction${count===1?'':'s'}</option>`}).join('');
  const networkOptions=WalletSync.NETWORKS.map(network=>`<option value="${network.chainId}" ${String(network.chainId)===String(explorerCsvState.chainId||1)?'selected':''}>${esc(network.name)}</option>`).join('');
  const overview=wallets.length?`You have <b>${wallets.length} wallet${wallets.length===1?'':'s'}</b>: ${wallets.map(wallet=>esc(wallet.name||shortAddress(wallet.address))).join(', ')}.`:'You have no wallets yet: create one for these files.';
  const details=chosen
    ?`<div class="csv-wallet-chosen"><span><small>Address</small><b>${esc(chosen.address)}</b></span><span><small>Network</small><b>${esc(csvWalletNetwork(chosen).name)}</b></span></div>`
    :`<div class="csv-new-wallet"><div class="field"><label for="explorerCsvName">New wallet name</label><input id="explorerCsvName" placeholder="e.g. Main wallet, Trading, Cold storage" autocomplete="off" value="${esc(explorerCsvState.newName||'')}" oninput="explorerCsvState.newName=this.value"></div><div class="field"><label for="explorerCsvWallet">Wallet address</label><input id="explorerCsvWallet" placeholder="0x… (filled in from the files)" autocomplete="off" value="${esc(explorerCsvState.wallet||'')}" oninput="explorerCsvState.wallet=this.value;explorerCsvState.locked=true;checkExplorerCsvFiles()"></div><div class="field"><label for="explorerCsvNetwork">Network</label><select id="explorerCsvNetwork" onchange="explorerCsvState.chainId=this.value;explorerCsvState.locked=true;checkExplorerCsvFiles()">${networkOptions}</select></div></div>`;
  return `<div class="field"><label for="explorerCsvTarget">Import into wallet</label><select id="explorerCsvTarget" onchange="chooseCsvWallet(this.value)">${options}<option value="new" ${chosen?'':'selected'}>+ Create a new wallet</option></select></div><p class="small csv-wallet-overview">${overview} <a href="wallets.html">Manage wallets</a></p>${details}`;
}
function renderCsvWalletPick(){const box=document.getElementById('csvWalletPick');if(box)box.innerHTML=csvWalletPickHtml()}
function chooseCsvWallet(value){
  explorerCsvState.target=value;explorerCsvState.locked=true;
  if(value==='new'&&!explorerCsvState.wallet)explorerCsvState.wallet=csvFilesWallet();
  renderCsvWalletPick();checkExplorerCsvFiles();
}
function checkExplorerCsvFiles(){
  setExplorerCsvStatus('');
  if(autoPickCsvWallet())renderCsvWalletPick();
  const wallet=explorerCsvTarget();
  const chosen=csvSelectedWallet();
  const walletName=chosen?`<b>${esc(chosen.name||shortAddress(chosen.address))}</b>`:esc(shortAddress(wallet));
  for(const file of explorerCsvState.files)file.otherWallet=Boolean(wallet&&file.kind&&file.wallet&&file.wallet!==wallet);
  renderExplorerCsvFiles();
  if(!explorerCsvState.files.length)return;
  const usable=explorerCsvState.files.filter(file=>file.kind&&!file.otherWallet);
  const others=explorerCsvState.files.filter(file=>file.otherWallet);
  const otherNote=others.length?`<b>${others.length} file${others.length===1?' belongs':'s belong'} to another wallet</b> (${[...new Set(others.map(file=>esc(shortAddress(file.wallet))))].join(', ')}) and will be left out, so each wallet's books stay separate. Import ${others.length===1?'it':'them'} afterwards into ${others.length===1?'its':'their'} own wallet. `:'';
  const missing=['txlist','tokentx'].filter(kind=>!usable.some(file=>file.kind===kind)).map(kind=>WalletSync.CSV_KINDS[kind]);
  if(!usable.length)setExplorerCsvStatus(others.length?`${otherNote}No file belongs to ${walletName}: pick the wallet these files are from, or create a new one.`:'None of these files is a block-explorer export. Download them from the explorer tabs as described above.','error');
  else if(missing.length)setExplorerCsvStatus(`${otherNote}You can add more files: choose files again and they are added to this list. If the wallet has any, also add the <b>${missing.join('</b> and <b>')}</b> export${missing.length===1?'':'s'}, or the balances will not be complete.`,'warn');
  else setExplorerCsvStatus(`${otherNote}${usable.length} file${usable.length===1?'':'s'} ready for ${walletName}. Press <b>Import wallet CSV</b>.`,others.length?'warn':'');
}
async function importExplorerCsv(){
  checkExplorerCsvFiles();
  let chosen=csvSelectedWallet(),address,chainId;
  if(chosen){address=chosen.address;chainId=csvWalletNetwork(chosen).chainId}
  else{
    address=String(explorerCsvState.wallet||'').trim();chainId=Number(explorerCsvState.chainId||1);
    const name=String(explorerCsvState.newName||'').trim();
    if(!name){setExplorerCsvStatus('Give the new wallet a name, for example <b>Main wallet</b>.','error');document.getElementById('explorerCsvName')?.focus();return}
    if(!/^0x[a-fA-F0-9]{40}$/.test(address)){setExplorerCsvStatus('Enter the new wallet address: 0x followed by 40 characters.','error');return}
  }
  const usable=explorerCsvState.files.filter(file=>file.kind&&!file.otherWallet);
  if(!usable.length){setExplorerCsvStatus(explorerCsvState.files.length?'None of the chosen files belongs to this wallet. Pick the wallet these files are from, or create a new one.':'Choose the CSV files you downloaded from the block explorer first.','error');return}
  const network=WalletSync.networkByChain(chainId);
  const symbol=usable.map(file=>file.nativeSymbol).find(Boolean);
  if(symbol&&symbol!==network.nativeAsset&&!(symbol==='MATIC'&&network.nativeAsset==='POL')){setExplorerCsvStatus(`These files are in ${esc(symbol)}, but ${esc(network.name)} uses ${esc(network.nativeAsset)}. ${chosen?'Pick a wallet on the network the files came from.':'Pick the network the files came from.'}`,'error');return}
  const datasets=WalletSync.csvDatasets(usable);
  const fetched=WalletSync.normalizeHistory(datasets,{address,chainId,hiddenContracts:hiddenContractsFor(chainId)});
  fetched.datasetCounts=Object.fromEntries(Object.entries(datasets).filter(([,rows])=>rows.length).map(([kind,rows])=>[kind,rows.length]));
  if(!fetched.records.length){setExplorerCsvStatus('No movements for this wallet were found in these files. Check the wallet.','error');return}
  // A new wallet is saved with its name; the same address on the same network is never saved twice.
  if(!chosen){
    chosen=csvEvmWallets().find(wallet=>wallet.network===network.id&&wallet.address.toLowerCase()===address.toLowerCase());
    if(!chosen){
      const id=Math.max(0,...db.wallets.map(wallet=>Number(wallet.id)||0))+1;
      chosen={id,name:String(explorerCsvState.newName).trim(),token:network.nativeAsset,network:network.id,address,tokenAddress:'',decimals:18};
      db.wallets.push(chosen);
    }
  }
  let booked;
  try{booked=bookWalletHistory(address,chainId,fetched,{csvImportedAt:new Date().toISOString()})}catch(error){setExplorerCsvStatus(esc(error.message),'error');return}
  const {added,already,imported,sync}=booked;const stats=fetched.stats;
  // Files of other wallets stay in the list, ready to import next.
  explorerCsvState.files=explorerCsvState.files.filter(file=>file.otherWallet);
  const leftOver=explorerCsvState.files.length;
  explorerCsvState.target=String(chosen.id);explorerCsvState.locked=false;explorerCsvState.newName='';explorerCsvState.wallet='';
  const summary=`Imported ${fetched.records.length} records into <b>${esc(chosen.name||shortAddress(address))}</b> (${esc(shortAddress(address))}, ${esc(network.name)}): <b>${added} new</b>, ${already} already in the software.${stats.failed?` ${stats.failed} failed transaction${stats.failed===1?' was':'s were'} booked as gas fee only.`:''}${stats.zeroValue?` ${stats.zeroValue} zero-value transfer${stats.zeroValue===1?' was':'s were'} left out: these are address-poisoning attempts.`:''}${stats.unrelated?` ${stats.unrelated} row${stats.unrelated===1?' that does':'s that do'} not involve this wallet ${stats.unrelated===1?'was':'were'} left out.`:''}${leftOver?` The ${leftOver} file${leftOver===1?'':'s'} of another wallet ${leftOver===1?'is':'are'} still listed: check the wallet below and press Import wallet CSV again.`:''}`;
  for(const file of explorerCsvState.files)file.otherWallet=false;
  autoPickCsvWallet();
  render();
  setExplorerCsvStatus(`${summary} <a href="sync.html">Open Wallet Sync</a> to compare with on-chain balances and review fake tokens.`,'ok');
  const fake=new Set(fakeCandidatesFor(sync).filter(item=>item.verdict==='likely').map(item=>item.contract));
  const toPrice=imported.filter(tx=>!tx.nft&&!fake.has(String(tx.tokenContract||'').toLowerCase()));
  if(toPrice.length)await updateImportedPrices(toPrice,'explorerCsvPriceStatus',`Fetching prices for ${toPrice.length} new records…`);
}
function csvNumber(value){
  const raw=String(value??'').trim().replace(/^\((.*)\)$/,'-$1').replace(/[,$\s]/g,'');
  const match=raw.match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
  const number=match?Number(match[0]):NaN;
  return Number.isFinite(number)?number:NaN;
}
function exchangeType(value,amount=0){
  const type=String(value||'').trim().toLowerCase();
  if(/\b(buy|purchase)\b/.test(type))return'Buy';
  if(/\b(sell|sale)\b/.test(type))return'Sell';
  if(/\b(reward|staking|airdrop|mining|interest|earn)\b/.test(type))return'Reward';
  if(/\b(deposit|receive|received)\b/.test(type))return'Deposit';
  if(/\b(withdraw|send|sent)\b/.test(type))return'Withdrawal';
  if(/\b(convert|conversion|transfer|trade|swap)\b/.test(type))return'Transfer';
  return amount<0?'Withdrawal':'Deposit';
}
function krakenAsset(value){
  const asset=String(value||'').trim().toUpperCase();
  const aliases={XXBT:'BTC',XBT:'BTC',XETH:'ETH',XXDG:'DOGE',XDG:'DOGE',XXRP:'XRP',XXLM:'XLM',XLTC:'LTC',ZUSD:'USD',ZEUR:'EUR',ZGBP:'GBP',ZCAD:'CAD',ZAUD:'AUD'};
  return aliases[asset]||asset;
}
function binanceMarket(value){
  const market=String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const quotes=['FDUSD','USDT','USDC','BUSD','TUSD','USDP','USD','EUR','GBP','AUD','BTC','ETH','BNB','BRL','TRY'];
  const quote=quotes.find(item=>market.endsWith(item));
  if(!quote||market.length<=quote.length)return null;
  return{asset:market.slice(0,-quote.length),quote};
}
function mapExchangeCSVRow(provider,row,index){
  const dateValue=pick(row,['timestamp','utctime','dateutc','time','date','createdat']);
  const parsedDate=dateValue?dateFromAny(dateValue):'';
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(parsedDate)&&!Number.isNaN(new Date(`${parsedDate}T00:00:00Z`).getTime());
  const assetValue=pick(row,['asset','coin','currency','symbol']);
  const qtyValue=pick(row,['quantitytransacted','quantity','amount','change','vol']);
  const priceValue=pick(row,['spotpriceattransaction','unitprice','price','rate']);
  const feeValue=pick(row,['fees','fee','commission','feesandorspread','feesandspread','transactionfee']);
  const transactionId=pick(row,['transactionid','tradeid','txid','txhash','id','refid']);
  const rawType=provider==='kraken'&&String(pick(row,['type'])).toLowerCase()==='trade'
    ?pick(row,['subtype','type'])
    :pick(row,['transactiontype','operation','type','subtype']);
  const note=pick(row,['notes','remark','description','details','misc']);
  const out=[];
  if(provider==='coinbase'){
    const asset=String(assetValue||'').trim().toUpperCase(),qty=csvNumber(qtyValue),type=exchangeType(rawType,qty);
    if(!validDate||!asset||!Number.isFinite(qty)||qty===0)return[];
    let price=csvNumber(priceValue);
    const subtotal=csvNumber(pick(row,['subtotal','total']));
    if((!Number.isFinite(price)||price<=0)&&Number.isFinite(subtotal)&&qty!==0)price=Math.abs(subtotal/qty);
    const currency=String(pick(row,['currency','subtotalcurrency','pricecurrency'])||'USD').toUpperCase();
    const fee=csvNumber(feeValue),conversion=/convert/i.test(rawType);
    out.push({date:parsedDate,asset,type,qty:Math.abs(qty),price:Number.isFinite(price)&&price>0?price:0,priceCurrency:currency,fee:Number.isFinite(fee)?Math.abs(fee):0,feeCurrency:currency,priceSource:'Coinbase CSV',notes:`Coinbase ${rawType||type}${conversion?'; possible taxable conversion needs both legs':''}${note?`; ${note}`:''}`,txHash:transactionId,source:'exchange-coinbase',wallet:'Coinbase',accountId:'exchange:coinbase'});
  }else if(provider==='binance'&&(row.utctime!==undefined||row.operation!==undefined)){
    const asset=String(pick(row,['coin','asset','currency'])).trim().toUpperCase(),qty=csvNumber(pick(row,['change','amount','quantity']));
    if(!validDate||!asset||!Number.isFinite(qty)||qty===0)return[];
    const type=exchangeType(rawType,qty);
    out.push({date:parsedDate,asset,type,qty:Math.abs(qty),price:0,priceCurrency:'USD',priceSource:'Binance account CSV',fee:0,notes:`Binance ${rawType||type}${note?`; ${note}`:''}`,txHash:transactionId,source:'exchange-binance',wallet:'Binance',accountId:'exchange:binance'});
  }else if(provider==='binance'){
    const market=binanceMarket(pick(row,['market','pair']));
    const side=pick(row,['type','side']),asset=String(assetValue||market?.asset||'').trim().toUpperCase();
    const qty=csvNumber(pick(row,['executed','executedqty','amount','quantity'])),price=csvNumber(priceValue);
    if(!validDate||!asset||!Number.isFinite(qty)||qty===0)return[];
    const quote=market?.quote||String(pick(row,['quoteasset','currency'])||'USDT').toUpperCase();
    const quoteCurrency=['USDT','USDC','BUSD','FDUSD','TUSD'].includes(quote)?'USD':quote;
    const priceCurrency=quoteCurrency===db.settings.currency?db.settings.currency:'USD';
    const usablePrice=quoteCurrency===db.settings.currency||(['USDT','USDC','BUSD','FDUSD','TUSD'].includes(quote)&&db.settings.currency==='USD');
    const fee=csvNumber(feeValue),feeAsset=String(pick(row,['feecoin','feeasset'])).toUpperCase();
    const fiatFee=['USD','EUR','GBP','AUD','CAD','PKR','USDT','USDC','BUSD','FDUSD','TUSD'].includes(feeAsset);
    out.push({date:parsedDate,asset,type:exchangeType(side,qty),qty:Math.abs(qty),price:usablePrice&&Number.isFinite(price)&&price>0?price:0,priceCurrency,priceSource:'Binance trade CSV',fee:Number.isFinite(fee)?Math.abs(fee):0,feeAsset:feeAsset&&!fiatFee?feeAsset:undefined,feeCurrency:fiatFee?(feeAsset.startsWith('USD')||['USDT','USDC','BUSD','FDUSD','TUSD'].includes(feeAsset)?'USD':feeAsset):undefined,notes:`Binance ${side||'trade'} CSV${!usablePrice?'; quote currency requires conversion before using price':''}${note?`; ${note}`:''}`,txHash:transactionId,source:'exchange-binance',wallet:'Binance',accountId:'exchange:binance'});
  }else if(provider==='kraken'){
    const asset=krakenAsset(assetValue),qty=csvNumber(qtyValue),typeText=String(rawType||'').toLowerCase();
    if(!validDate||!asset||['USD','EUR','GBP','AUD','CAD','PKR'].includes(asset)||!Number.isFinite(qty)||qty===0)return[];
    const type=exchangeType(typeText,qty),fee=csvNumber(feeValue),price=csvNumber(priceValue);
    out.push({date:parsedDate,asset,type,qty:Math.abs(qty),price:Number.isFinite(price)&&price>0?Math.abs(price):0,priceCurrency:String(pick(row,['quote','currency'])||'USD').toUpperCase(),priceSource:'Kraken ledger CSV',fee:Number.isFinite(fee)?Math.abs(fee):0,feeAsset:Number.isFinite(fee)&&fee!==0?asset:undefined,notes:`Kraken ${typeText||type}; review paired trade legs${note?`; ${note}`:''}`,txHash:transactionId,source:'exchange-kraken',wallet:'Kraken',accountId:'exchange:kraken'});
  }else{
    const asset=String(assetValue||'').trim().toUpperCase(),qty=csvNumber(qtyValue),price=csvNumber(priceValue),fee=csvNumber(feeValue);
    if(!validDate||!asset||!Number.isFinite(qty)||qty===0)return[];
    const currency=String(pick(row,['currency','pricecurrency','quotecurrency'])||db.settings.currency).toUpperCase(),feeAsset=String(pick(row,['feeasset','feecurrency'])).toUpperCase();
    const type=exchangeType(rawType,qty);
    const usablePrice=currency===db.settings.currency;
    out.push({date:parsedDate,asset,type,qty:Math.abs(qty),price:usablePrice&&Number.isFinite(price)&&price>0?price:0,priceCurrency:db.settings.currency,priceSource:`${provider} CSV`,fee:Number.isFinite(fee)?Math.abs(fee):0,feeAsset:feeAsset&&!['USD','EUR','GBP','AUD','CAD','PKR'].includes(feeAsset)?feeAsset:undefined,feeCurrency:feeAsset&&['USD','EUR','GBP','AUD','CAD','PKR'].includes(feeAsset)?feeAsset:currency,notes:`Imported ${provider} CSV${!usablePrice?'; quote currency requires conversion before using price':''}${note?`; ${note}`:''}`,txHash:transactionId,source:`exchange-${provider}`,wallet:provider,accountId:`exchange:${provider}`});
  }
  return out.map(tx=>({...tx,sourceKey:tx.txHash?`${tx.source}:${String(tx.txHash).toLowerCase()}:${tx.asset}`:`${tx.source}:row:${index}:${tx.date}:${tx.asset}:${tx.qty}`}));
}
async function importExchangeCSV(){
  const file=document.getElementById('exchangeCsv')?.files?.[0],provider=document.getElementById('exchangeProvider')?.value;
  const status=document.getElementById('exchangeImportStatus');
  if(!file){status.textContent='Choose an exchange CSV file first.';return}
  try{
    const records=parseCSV(await file.text()),transactions=[];
    let invalid=0;
    records.forEach((row,index)=>{
      const mapped=mapExchangeCSVRow(provider,row,index);
      if(mapped.length)transactions.push(...mapped);else invalid++;
    });
    if(!transactions.length)throw Error('No supported transaction rows were found. Check the selected exchange and CSV headers.');
    const start=db.transactions.length;let added=0,duplicates=0;
    for(const tx of transactions){if(addImported(tx))added++;else duplicates++}
    const imported=db.transactions.slice(start);
    postPendingTransactions(imported);save();render();
    const nextStatus=document.getElementById('exchangeImportStatus');
    const message=`${provider} import complete: ${added} added, ${duplicates} duplicates skipped${invalid?`, ${invalid} unsupported rows ignored`:''}.`;
    if(nextStatus)nextStatus.textContent=message;
    await updateImportedPrices(imported,'exchangeImportStatus',message);
  }catch(error){status.textContent=`Exchange CSV import failed: ${error.message}`}
}
const evmNetworks=WalletSync.NETWORKS;
// ---- Wallet Sync page -------------------------------------------------------
// The Etherscan key lives only in this object while the page is open; it is never saved.
const syncState={key:'',selected:null,fetched:{},causes:{},busy:false};
const preciseQty=n=>Number.isFinite(Number(n))?Number(Number(n).toPrecision(12)).toLocaleString('en-US',{maximumFractionDigits:18}):'—';
const syncId=(chainId,address)=>`${Number(chainId)}:${String(address).toLowerCase()}`;
function syncRecord(id){return db.walletSyncs.find(item=>item.id===id)||null}
function syncNetwork(sync){return WalletSync.networkByChain(sync.chainId)}
function etherscanFetchJson(url){return fetch(url).then(response=>{if(!response.ok)throw Error(`Etherscan HTTP ${response.status}`);return response.json()})}
function takeSyncKey(){
  const input=document.getElementById('syncKey');
  const typed=String(input?.value||'').trim();
  if(typed){syncState.key=typed;input.value=''}
  return syncState.key;
}
function forgetSyncKey(){syncState.key='';render()}
function setSyncMessage(text,tone=''){
  const element=document.getElementById('syncMessage');
  if(element){element.textContent=text;element.className=`sync-message ${tone}`}
}
function hiddenContractsFor(chainId){return db.hiddenTokens.filter(item=>Number(item.chainId)===Number(chainId)).map(item=>item.contract)}
function trustedContractsFor(chainId){return db.trustedTokens.filter(item=>Number(item.chainId)===Number(chainId)).map(item=>item.contract)}
function fakeCandidatesFor(sync){
  return WalletSync.fakeTokenCandidates(db.transactions,sync.address,sync.chainId,{trustedContracts:trustedContractsFor(sync.chainId),zeroValueByContract:sync.zeroValueByContract||{},isPriced:tx=>Number(tx.price)>0});
}
function renderSyncProgress(progress){
  const element=document.getElementById('syncProgress');
  if(!element)return;
  element.innerHTML=progress.map(item=>`<li class="${item.done?'done':item.active?'active':''}"><span>${esc(item.label)}</span><b>${item.done?`${item.count} record${item.count===1?'':'s'}`:item.active?`fetching${item.count?` · ${item.count} so far`:''}…`:'waiting'}</b></li>`).join('');
}
async function fetchWalletHistory(address,chainId,key){
  const datasets=WalletSync.DATASETS.filter(dataset=>!dataset.chains||dataset.chains.includes(Number(chainId)));
  const progress=datasets.map(dataset=>({action:dataset.action,label:dataset.label,count:0}));
  renderSyncProgress(progress);
  const raw=await WalletSync.fetchHistory({address,chainId,key,fetchJson:etherscanFetchJson,onProgress:update=>{
    const item=progress.find(entry=>entry.action===update.action);
    if(!item)return;
    progress.forEach(entry=>entry.active=false);
    item.count=update.count;item.active=!update.done;item.done=Boolean(update.done);
    renderSyncProgress(progress);
  }});
  const fetched=WalletSync.normalizeHistory(raw,{address,chainId,hiddenContracts:hiddenContractsFor(chainId)});
  fetched.datasetCounts=Object.fromEntries(Object.entries(raw).map(([action,rows])=>[action,rows.length]));
  return fetched;
}
async function startWalletSync(){
  if(syncState.busy)return;
  const parsed=WalletSync.parseAddressInput(document.getElementById('syncAddress').value);
  const select=document.getElementById('syncNetwork');
  if(parsed.network)select.value=String(parsed.network.chainId);
  const chainId=Number(select.value);
  const key=takeSyncKey();
  if(!parsed.address){setSyncMessage('Paste a public wallet address (0x… with 40 characters) or an Etherscan address link.','error');return}
  if(!key){setSyncMessage('Enter your Etherscan API key. It stays in memory only while this page is open.','error');return}
  await runWalletSync(parsed.address,chainId);
}
async function resyncWallet(id){
  const sync=syncRecord(id);if(!sync||syncState.busy)return;
  if(!takeSyncKey()){syncState.selected=id;render();setSyncMessage('Enter your Etherscan API key above, then press Re-sync again.','error');return}
  await runWalletSync(sync.address,sync.chainId);
}
async function runWalletSync(address,chainId){
  const network=WalletSync.networkByChain(chainId);
  syncState.busy=true;
  document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=true);
  setSyncMessage(`Reading ${network.name} history for ${address}…`);
  let fetched;
  try{
    fetched=await fetchWalletHistory(address,chainId,syncState.key);
  }catch(error){
    syncState.busy=false;
    if(/API key/.test(error.message))syncState.key='';
    document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=false);
    const progress=document.getElementById('syncProgress');if(progress)progress.innerHTML='';
    setSyncMessage(`Sync stopped: ${error.message} Nothing was saved, so you can safely try again.`,'error');
    return;
  }
  // Everything was fetched before this point, so a failed request never leaves a partial sync.
  let booked;
  try{booked=bookWalletHistory(address,chainId,fetched,{lastSyncedAt:new Date().toISOString(),lastBlock:fetched.lastBlock})}catch(error){
    syncState.busy=false;render();
    setSyncMessage(error.message,'error');
    return;
  }
  const {added,already,imported,sync,id}=booked;
  syncState.fetched[id]=fetched;delete syncState.causes[id];syncState.selected=id;syncState.busy=false;
  const stats=fetched.stats;
  const summary=`Synced ${fetched.records.length} on-chain records: ${added} new, ${already} already in the software.${stats.failed?` ${stats.failed} failed transaction${stats.failed===1?' was':'s were'} booked as gas only.`:''}${stats.zeroValue?` ${stats.zeroValue} zero-value transfer${stats.zeroValue===1?' was':'s were'} ignored: these are address-poisoning attempts, so never copy a recipient address from this wallet's history.`:''}${stats.hiddenSkipped?` ${stats.hiddenSkipped} record${stats.hiddenSkipped===1?'':'s'} of removed fake tokens skipped.`:''}`;
  render();setSyncMessage(summary,'ok');
  await checkWalletBalances(id,summary);
  const fake=new Set(fakeCandidatesFor(sync).filter(item=>item.verdict==='likely').map(item=>item.contract));
  const toPrice=imported.filter(tx=>!tx.nft&&!fake.has(String(tx.tokenContract||'').toLowerCase()));
  if(toPrice.length)await updateImportedPrices(toPrice,'syncMessage',summary);
}
async function findDifferenceCauses(id){
  const sync=syncRecord(id);if(!sync||syncState.busy)return;
  syncState.selected=id;
  if(!syncState.fetched[id]){
    if(!takeSyncKey()){render();setSyncMessage('Enter your Etherscan API key above so the on-chain history can be compared.','error');return}
    syncState.busy=true;
    setSyncMessage('Reading the full on-chain history to compare record by record…');
    try{syncState.fetched[id]=await fetchWalletHistory(sync.address,sync.chainId,syncState.key)}
    catch(error){syncState.busy=false;setSyncMessage(`Could not read history: ${error.message}`,'error');return}
    syncState.busy=false;
  }
  syncState.causes[id]=WalletSync.diagnose(db.transactions,syncState.fetched[id],sync.address,sync.chainId);
  render();
  const count=syncState.causes[id].length;
  setSyncMessage(count?`Found ${count} cause${count===1?'':'s'} of difference. Review them in step 3.`:'Every record matches the chain. Any remaining difference is explained in step 3.',count?'warn':'ok');
  document.getElementById('step-fix')?.scrollIntoView({behavior:'smooth',block:'start'});
}
function removeRecords(records,reason){
  const ids=new Set(records.map(tx=>Number(tx.id)));
  for(const tx of db.transactions)if(ids.has(Number(tx.id)))reverseJournalEntries(tx,reason);
  db.transactions=db.transactions.filter(tx=>!ids.has(Number(tx.id)));
}
function applyCause(sync,cause,fetched,selectedIds=null){
  if(cause.fix==='remove'){
    const records=selectedIds?cause.records.filter(tx=>selectedIds.has(Number(tx.id))):cause.records;
    removeRecords(records,`Wallet reconciliation: ${cause.title}`);
    if(cause.code==='failed'){
      const hashes=new Set(records.map(tx=>String(tx.txHash||'').toLowerCase()));
      const fees=fetched.records.filter(record=>hashes.has(record.txHash)&&record.type==='Fee');
      const start=db.transactions.length;fees.forEach(addImported);postPendingTransactions(db.transactions.slice(start));
    }
    return records.length;
  }
  if(cause.fix==='correct'){
    for(const {tx,chain} of cause.corrections){
      const live=db.transactions.find(item=>Number(item.id)===Number(tx.id));if(!live)continue;
      reverseJournalEntries(live,'Corrected to on-chain values by wallet reconciliation');
      Object.assign(live,{qty:chain.qty,qtyExact:chain.qtyExact,rawValue:chain.rawValue,fee:chain.fee,feeAsset:chain.feeAsset,feeRawWei:chain.feeRawWei,type:chain.type,status:'Needs review'});
      postPendingTransactions([live]);
    }
    return cause.corrections.length;
  }
  if(cause.fix==='add'){
    const start=db.transactions.length;let added=0;
    for(const record of cause.records)if(addImported(record))added++;
    postPendingTransactions(db.transactions.slice(start));
    return added;
  }
  return 0;
}
function fixCause(id,code){
  const sync=syncRecord(id),fetched=syncState.fetched[id];
  const cause=(syncState.causes[id]||[]).find(item=>item.code===code);
  if(!sync||!fetched||!cause)return;
  let selectedIds=null;
  if(cause.optional){
    selectedIds=new Set([...document.querySelectorAll(`.cause-pick[data-cause="${code}"]:checked`)].map(box=>Number(box.value)));
    if(!selectedIds.size){alert('Tick the records you want to remove first.');return}
  }
  const count=selectedIds?selectedIds.size:cause.fix==='correct'?cause.corrections.length:cause.records.length;
  const verb=cause.fix==='add'?'Add':cause.fix==='correct'?'Correct':'Remove';
  if(!confirm(`${verb} ${count} record${count===1?'':'s'} (${cause.title})?${cause.fix==='add'?'':' Posted journal entries are reversed for audit.'}`))return;
  const changed=applyCause(sync,cause,fetched,selectedIds);
  save();
  syncState.causes[id]=WalletSync.diagnose(db.transactions,fetched,sync.address,sync.chainId);
  render();setSyncMessage(`${{Add:"Added",Correct:"Corrected",Remove:"Removed"}[verb]} ${changed} record${changed===1?'':'s'}. Press "Check balances" to confirm against the chain.`,'ok');
}
function fixAllSafeCauses(id){
  const sync=syncRecord(id),fetched=syncState.fetched[id];
  const causes=(syncState.causes[id]||[]).filter(cause=>!cause.optional);
  if(!sync||!fetched||!causes.length)return;
  if(!confirm(`Apply ${causes.length} fix${causes.length===1?'':'es'}:\n${causes.map(cause=>`• ${cause.title} (${cause.fix==='correct'?cause.corrections.length:cause.records.length})`).join('\n')}\n\nPosted journal entries for changed records are reversed for audit.`))return;
  let changed=0;
  for(const cause of causes)changed+=applyCause(sync,cause,fetched);
  save();
  syncState.causes[id]=WalletSync.diagnose(db.transactions,fetched,sync.address,sync.chainId);
  render();setSyncMessage(`Applied ${causes.length} fix${causes.length===1?'':'es'} to ${changed} record${changed===1?'':'s'}. Press "Check balances" to confirm against the chain.`,'ok');
}
function postBalanceAdjustment(id,key){
  const sync=syncRecord(id);if(!sync?.onchain)return;
  const network=syncNetwork(sync);
  const software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
  const row=WalletSync.compareBalances(software,sync.onchain.balances).find(item=>item.key===key);
  if(!row||row.status!=='difference')return;
  const reason=prompt(`Post an adjustment of ${row.difference>0?'+':''}${preciseQty(row.difference)} ${row.asset} so the software matches the chain.\n\nWhy is there a difference? (kept in the record's notes)`,'Rebasing token / L1 data fee / unexplained');
  if(reason===null)return;
  const today=new Date().toISOString().slice(0,10);
  const record={date:today,time:new Date().toISOString(),asset:row.asset,type:row.difference>0?'Deposit':'Withdrawal',category:'Other',qty:Math.abs(row.difference),price:0,fee:0,wallet:sync.address,chainId:sync.chainId,network:network.name,accountId:`${network.id}:${sync.address.toLowerCase()}`,tokenContract:row.contract||undefined,source:'balance-adjustment',sourceKey:`balance-adjustment:${sync.chainId}:${sync.address.toLowerCase()}:${key}:${Date.now()}`,notes:`Balance adjustment to on-chain balance checked ${new Date(sync.onchain.checkedAt).toLocaleString()}. Reason: ${reason||'not given'}`};
  const start=db.transactions.length;addImported(record);postPendingTransactions(db.transactions.slice(start));save();render();
  setSyncMessage(`Posted a ${record.type.toLowerCase()} adjustment of ${preciseQty(record.qty)} ${row.asset}. It is marked Needs review in Transactions.`,'ok');
}
function removeFakeTokens(id){
  const sync=syncRecord(id);if(!sync)return;
  const contracts=new Set([...document.querySelectorAll('.fake-pick:checked')].map(box=>box.value));
  if(!contracts.size){alert('Tick the tokens you want to remove first.');return}
  const candidates=fakeCandidatesFor(sync).filter(item=>contracts.has(item.contract));
  const recordCount=candidates.reduce((sum,item)=>sum+item.records.length,0);
  if(!confirm(`Remove ${candidates.length} fake token${candidates.length===1?'':'s'} and their ${recordCount} record${recordCount===1?'':'s'}?\n\nThey are hidden from future syncs. You can restore them from the "Removed tokens" list.`))return;
  for(const candidate of candidates){
    const records=db.transactions.filter(tx=>candidate.records.some(item=>Number(item.id)===Number(tx.id)));
    removeRecords(records,'Removed fake token');
    db.hiddenTokens.push({chainId:sync.chainId,contract:candidate.contract,symbol:candidate.symbol,name:candidate.name,reasons:candidate.reasons,hiddenAt:new Date().toISOString(),records:records.map(tx=>({...tx}))});
  }
  if(sync.onchain)for(const contract of contracts)delete sync.onchain.balances[contract];
  save();delete syncState.causes[id];
  if(syncState.fetched[id])syncState.fetched[id].records=syncState.fetched[id].records.filter(record=>!contracts.has(String(record.tokenContract||'')));
  render();setSyncMessage(`Removed ${candidates.length} fake token${candidates.length===1?'':'s'} (${recordCount} record${recordCount===1?'':'s'}).`,'ok');
}
function trustToken(chainId,contract){
  for(const tx of db.transactions)if(Number(tx.chainId)===Number(chainId)&&String(tx.tokenContract||'').toLowerCase()===contract&&tx.spam){tx.spam=false;tx.reconciled=false;tx.status='Needs review';delete tx.reconciledAt}
  if(!db.trustedTokens.some(item=>Number(item.chainId)===Number(chainId)&&item.contract===contract))db.trustedTokens.push({chainId:Number(chainId),contract,trustedAt:new Date().toISOString()});
  save();render();setSyncMessage('Marked as a real token. It will not be flagged again.','ok');
}
function restoreHiddenToken(chainId,contract){
  const index=db.hiddenTokens.findIndex(item=>Number(item.chainId)===Number(chainId)&&item.contract===contract);
  if(index<0)return;
  const [hidden]=db.hiddenTokens.splice(index,1);
  let restored=0;
  for(const tx of hidden.records||[])if(!db.transactions.some(item=>item.sourceKey===tx.sourceKey)){db.transactions.push({...tx});restored++}
  if(!db.trustedTokens.some(item=>Number(item.chainId)===Number(chainId)&&item.contract===contract))db.trustedTokens.push({chainId:Number(chainId),contract,trustedAt:new Date().toISOString()});
  save();render();setSyncMessage(`Restored ${hidden.symbol||'token'} with ${restored} record${restored===1?'':'s'} and marked it as real.`,'ok');
}
function restoreOfficialTokens(chainId){
  const official=db.hiddenTokens.filter(item=>Number(item.chainId)===Number(chainId)&&WalletSync.isOfficialContract(chainId,item.contract));
  const names=official.map(item=>item.symbol).join(', ');
  for(const item of official)restoreHiddenToken(chainId,item.contract);
  setSyncMessage(`Restored ${names}. Press "Check balances" to read their on-chain quantities, then fetch missing prices on the Pricing page.`,'ok');
}
function selectSyncedWallet(id){syncState.selected=id;render()}
function forgetSyncedWallet(id){
  const sync=syncRecord(id);if(!sync)return;
  if(!confirm(`Remove ${sync.address} from the synced wallet list? Its transactions stay in the software; delete them from Wallets if you need to.`))return;
  db.walletSyncs=db.walletSyncs.filter(item=>item.id!==id);delete syncState.fetched[id];delete syncState.causes[id];
  if(syncState.selected===id)syncState.selected=null;
  save();render();
}
function syncStepFix(sync){
  const id=sync.id,causes=syncState.causes[id];
  const network=syncNetwork(sync);
  if(!causes)return `<p class="small">Press <b>Find causes</b>. The app reads the full on-chain history again and compares it with the software record by record: missing records, duplicates, failed transactions booked as transfers, edited amounts or fees, and records the chain does not have.</p>`;
  const txLink=tx=>tx.txHash?`<a href="${network.explorer}/tx/${esc(tx.txHash)}" target="_blank" rel="noopener">${esc(String(tx.txHash).slice(0,10))}…</a>`:'—';
  const recordRows=(cause)=>{
    const list=cause.fix==='correct'?cause.corrections.map(item=>({tx:item.tx,detail:`Software ${preciseQty(item.tx.qty)} ${esc(item.tx.asset)}${Number(item.tx.fee)?` (fee ${preciseQty(item.tx.fee)})`:''} ${esc(item.tx.type)} → chain ${preciseQty(item.chain.qty)}${Number(item.chain.fee)?` (fee ${preciseQty(item.chain.fee)})`:''} ${esc(item.chain.type)}`})):cause.records.map(tx=>({tx,detail:`${esc(tx.type)} ${preciseQty(tx.qty)} ${esc(tx.asset)}${tx.source?` · ${esc(tx.source)}`:''}`}));
    const shown=list.slice(0,50);
    return `<table class="cause-table"><tbody>${shown.map(({tx,detail})=>`<tr>${cause.optional?`<td><input type="checkbox" class="cause-pick" data-cause="${cause.code}" value="${Number(tx.id)}" aria-label="Select record"></td>`:''}<td>${esc(tx.date||'')}</td><td>${detail}</td><td>${txLink(tx)}</td></tr>`).join('')}</tbody></table>${list.length>50?`<p class="small">…and ${list.length-50} more.</p>`:''}`;
  };
  const safe=causes.filter(cause=>!cause.optional);
  const cards=causes.map(cause=>{
    const count=cause.fix==='correct'?cause.corrections.length:cause.records.length;
    const action=cause.optional?'Remove selected':cause.fix==='add'?`Add ${count}`:cause.fix==='correct'?`Correct ${count}`:`Remove ${count}`;
    return `<details class="cause-card ${cause.optional?'optional':''}" ${cause.optional?'open':''}><summary><span><b>${esc(cause.title)}</b> <span class="tag ${cause.optional?'pending':''}">${count}</span></span><small>${esc(cause.explain)}</small></summary>${recordRows(cause)}<button type="button" class="btn ${cause.fix==='remove'?'warn':'alt'}" onclick="fixCause('${id}','${cause.code}')">${action}</button></details>`;
  }).join('');
  const software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
  const projected=sync.onchain?WalletSync.compareBalances(WalletSync.projectAfterFixes(db.transactions,causes,sync.address,sync.chainId),sync.onchain.balances):[];
  const residual=sync.onchain?WalletSync.residualCauses(WalletSync.compareBalances(software,sync.onchain.balances),network):[];
  const residualAfterFixes=projected.filter(row=>row.status==='difference');
  const residualHtml=!safe.length&&residual.length?`<div class="cause-card residual"><b>Differences that no record explains</b><p class="small">${causes.some(cause=>cause.optional)?'<b>First check the manual or CSV records above</b>: if one of them is wrong, removing it may close this gap. ':''}These balances differ even though every synced record matches the chain. This happens when a balance changes without a transfer record. Post an adjustment only after you understand the reason.</p><div class="tablewrap"><table><thead><tr><th>ASSET</th><th>DIFFERENCE</th><th>LIKELY REASON</th><th></th></tr></thead><tbody>${residual.map(row=>`<tr><td><b>${esc(row.asset)}</b></td><td>${row.difference>0?'+':''}${preciseQty(row.difference)}</td><td><small>${row.hints.map(esc).join('<br>')}</small></td><td><button type="button" class="btn alt" onclick="postBalanceAdjustment('${id}','${esc(row.key)}')">Post adjustment</button></td></tr>`).join('')}</tbody></table></div></div>`:'';
  const projectedNote=safe.length&&sync.onchain?`<p class="small">${residualAfterFixes.length?`After these fixes, ${residualAfterFixes.length} asset${residualAfterFixes.length===1?'':'s'} would still differ; an adjustment option appears once the record fixes are done.`:'After these fixes every checked balance should match the chain.'}</p>`:'';
  if(!causes.length&&!residualHtml)return `<p class="small">${statusBadge('All records match the chain','complete')} ${sync.onchain&&residual.length===0?'and every checked balance matches.':'Press <b>Check balances</b> to confirm the totals.'}</p>`;
  return `${safe.length?`<div class="row cause-toolbar"><button type="button" class="btn" onclick="fixAllSafeCauses('${id}')">Fix all (${safe.length} cause${safe.length===1?'':'s'})</button><span class="small">Manual records are never removed automatically.</span></div>`:''}${projectedNote}${cards}${residualHtml}`;
}
// mode 'real' checks the coin and every token that is not flagged; mode 'fake' checks only flagged tokens.
async function checkWalletBalances(id,prefix='',mode='real'){
  const sync=syncRecord(id);if(!sync)return;
  syncState.selected=id;
  const key=takeSyncKey();
  if(!key){render();setSyncMessage('Enter your Etherscan API key above to read on-chain balances.','error');return}
  const network=syncNetwork(sync);
  const software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
  const flagged=new Set(fakeCandidatesFor(sync).map(item=>item.contract));
  if(!software.native)software.native={key:'native',asset:network.nativeAsset,contract:'',qty:0,decimals:18};
  const entries=Object.values(software).filter(entry=>mode==='fake'?flagged.has(entry.key):!flagged.has(entry.key));
  const balances=mode==='fake'&&sync.onchain?{...sync.onchain.balances}:{};
  if(mode==='real'&&sync.onchain)for(const [entryKey,value] of Object.entries(sync.onchain.balances))if(flagged.has(entryKey))balances[entryKey]=value;
  const status=document.getElementById(mode==='fake'?'fakeBalanceStatus':'balanceStatus');
  let done=0;
  for(const entry of entries){
    done++;
    if(status)status.textContent=`${prefix?prefix+' ':''}Reading on-chain balance ${done} of ${entries.length} (${entry.asset})…`;
    if(entry.key.startsWith('symbol:')){balances[entry.key]={asset:entry.asset,contract:'',error:'No token contract recorded (manual or CSV record), so the chain cannot be checked.'};continue}
    try{
      const params=entry.key==='native'?{chainid:sync.chainId,module:'account',action:'balance',address:sync.address,tag:'latest',apikey:key}:{chainid:sync.chainId,module:'account',action:'tokenbalance',contractaddress:entry.contract,address:sync.address,tag:'latest',apikey:key};
      const raw=await WalletSync.callEtherscan(params,{fetchJson:etherscanFetchJson,network});
      const decimals=entry.key==='native'?18:Number(entry.decimals);
      if(!Number.isInteger(decimals))throw Error('Token decimals unknown.');
      balances[entry.key]={asset:entry.asset,contract:entry.contract,qty:Number(WalletSync.toDecimalString(String(raw),decimals))};
    }catch(error){balances[entry.key]={asset:entry.asset,contract:entry.contract,error:error.message}}
    await new Promise(resolve=>setTimeout(resolve,220));
  }
  sync.onchain={checkedAt:mode==='fake'&&sync.onchain?sync.onchain.checkedAt:new Date().toISOString(),fakeCheckedAt:mode==='fake'?new Date().toISOString():sync.onchain?.fakeCheckedAt,balances};
  save();render();
  if(mode==='fake'){setSyncMessage(`Read the on-chain balance of ${entries.length} flagged token${entries.length===1?'':'s'}. Spoofed tokens usually show a balance that does not match their transfers.`,'ok');return}
  const rows=WalletSync.compareBalances(software,balances).filter(row=>!flagged.has(row.key));
  const differences=rows.filter(row=>row.status==='difference').length;
  setSyncMessage(`${prefix?prefix+' ':''}Real tokens: ${rows.filter(row=>row.status==='match').length} match, ${differences} with a difference.${differences?' Use "Find causes" in step 3.':''}`,differences?'warn':'ok');
}
function mergePoisoning(existing,incoming){
  const merged=new Map();
  for(const item of [...(existing||[]),...(incoming||[])])merged.set(`${item.hash}:${item.contract}:${item.counterparty}`,item);
  return [...merged.values()].sort((a,b)=>String(b.time).localeCompare(String(a.time))).slice(0,1000);
}
const shortAddress=value=>value?`${String(value).slice(0,8)}…${String(value).slice(-6)}`:'—';
function balanceRowHtml(sync,row,tags=''){
  const network=syncNetwork(sync);
  const contract=row.contract?`<a href="${network.explorer}/token/${esc(row.contract)}?a=${esc(sync.address)}" target="_blank" rel="noopener">${esc(shortAddress(row.contract))}</a>`:row.key==='native'?'Network coin':'—';
  const badge=row.status==='match'?statusBadge('Match','complete'):row.status==='difference'?statusBadge('Difference','warning'):statusBadge(row.error?'Not checked':'—','unavailable');
  const diff=row.difference===null?'—':row.status==='match'?'0':`<span class="${row.status==='difference'?(row.difference>0?'positive-amount':'negative-amount'):''}">${row.difference>0?'+':''}${preciseQty(row.difference)}</span>`;
  return `<tr><td><b>${esc(row.asset)}</b>${tags}${row.name?`<small class="sync-meta">${esc(row.name)}</small>`:''}</td><td>${contract}</td><td>${preciseQty(row.software)}</td><td>${row.onchain===null?`<small class="muted">${esc(row.error||'Not checked')}</small>`:preciseQty(row.onchain)}</td><td>${diff}</td><td>${badge}</td></tr>`;
}
function storedBalances(sync){
  // Balances saved as "skipped" by older versions are shown as not checked.
  return Object.fromEntries(Object.entries(sync.onchain?.balances||{}).map(([key,value])=>[key,value.skipped?{...value,error:'Not checked yet: press Check balances.',skipped:false}:value]));
}
function syncStepBalances(sync){
  const network=syncNetwork(sync);
  const flagged=new Set(fakeCandidatesFor(sync).map(item=>item.contract));
  const software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
  if(!software.native)software.native={key:'native',asset:network.nativeAsset,contract:'',qty:0};
  const rows=WalletSync.compareBalances(software,storedBalances(sync)).filter(row=>!flagged.has(row.key));
  const body=rows.map(row=>balanceRowHtml(sync,row,row.contract&&WalletSync.isOfficialContract(sync.chainId,row.contract)?' <span class="tag official-tag">Official</span>':'')).join('');
  const matched=rows.filter(row=>row.status==='match').length,differences=rows.filter(row=>row.status==='difference').length;
  const unchecked=rows.filter(row=>row.onchain===null);
  const recheck=sync.onchain&&unchecked.length?`<div class="sync-message warn recheck-note"><b>${unchecked.length} token${unchecked.length===1?' has':'s have'} no API balance yet</b> (${unchecked.map(row=>esc(row.asset)).join(', ')}). ${unchecked.some(row=>/Not checked yet/.test(row.error))?'The last check was made by an older version that skipped them. ':''}Enter your Etherscan API key in step 1 and press <b>Check balances</b>.</div>`:'';
  const summary=sync.onchain?`${recheck}<div class="split-summary"><span><b>${rows.length}</b> real asset${rows.length===1?'':'s'}</span><span>${statusBadge(`${matched} match`,'complete')}</span><span>${differences?statusBadge(`${differences} with a difference`,'warning'):unchecked.length?'':statusBadge('No differences','complete')}</span>${unchecked.length?`<span>${statusBadge(`${unchecked.length} not checked`,'unavailable')}</span>`:''}<span class="small">API balance checked ${new Date(sync.onchain.checkedAt).toLocaleString()} · Difference = API (on-chain) minus software</span></div>`:`<p class="small">Not checked yet. Press <b>Check balances</b> to read the API balance of the network coin and every real token from ${esc(network.name)}.</p>`;
  return `${summary}<div class="tablewrap"><table><thead><tr><th>TOKEN</th><th>CONTRACT</th><th>SOFTWARE BALANCE</th><th>API BALANCE</th><th>DIFFERENCE</th><th>STATUS</th></tr></thead><tbody>${body}</tbody></table></div>${flagged.size?`<p class="small">${flagged.size} suspected fake token${flagged.size===1?' is':'s are'} kept out of this table. Check ${flagged.size===1?'it':'them'} in step 4.</p>`:''}`;
}
function setFakeTransactions(id,ids,confirmed){
  const sync=syncRecord(id);if(!sync)return 0;
  const wanted=new Set(ids.map(Number));
  let changed=0;
  for(const tx of db.transactions){
    if(!wanted.has(Number(tx.id)))continue;
    if(confirmed){
      reverseJournalEntries(tx,'Confirmed fake token transaction');
      Object.assign(tx,{spam:true,reconciled:true,reconciledAt:new Date().toISOString(),status:'Reviewed',category:'Other'});
    }else{
      Object.assign(tx,{spam:false,reconciled:false,status:'Needs review'});delete tx.reconciledAt;
    }
    changed++;
  }
  save();render();
  return changed;
}
function reconcileSelectedFake(id,confirmed){
  const ids=[...document.querySelectorAll('.fake-tx-pick:checked')].map(box=>Number(box.value));
  if(!ids.length){alert('Tick the transactions first.');return}
  const changed=setFakeTransactions(id,ids,confirmed);
  setSyncMessage(confirmed?`Confirmed ${changed} transaction${changed===1?'':'s'} as fake and marked ${changed===1?'it':'them'} reconciled. They stay in the register, tagged Fake, and are left out of holdings, pricing and tax.`:`Reopened ${changed} transaction${changed===1?'':'s'} for review.`,'ok');
}
function reconcileFakeToken(id,contract){
  const sync=syncRecord(id);if(!sync)return;
  const token=fakeCandidatesFor(sync).find(item=>item.contract===contract);if(!token)return;
  const changed=setFakeTransactions(id,token.records.map(tx=>tx.id),true);
  setSyncMessage(`Confirmed all ${changed} ${token.symbol||'token'} transaction${changed===1?'':'s'} as fake and reconciled.`,'ok');
}
function toggleFakeTokenPicks(contract,checked){document.querySelectorAll(`.fake-tx-pick[data-contract="${contract}"]`).forEach(box=>box.checked=checked)}
function markPoisoningReviewed(id,reviewed){
  const sync=syncRecord(id);if(!sync)return;
  const keys=[...document.querySelectorAll('.poison-pick:checked')].map(box=>box.value);
  if(!keys.length){alert('Tick the attempts first.');return}
  const set=new Set(sync.poisoningReviewed||[]);
  keys.forEach(key=>reviewed?set.add(key):set.delete(key));
  sync.poisoningReviewed=[...set];save();render();
  setSyncMessage(`${reviewed?'Marked':'Reopened'} ${keys.length} poisoning attempt${keys.length===1?'':'s'}${reviewed?' as reviewed':''}.`,'ok');
}
function syncStepFake(sync){
  const network=syncNetwork(sync);
  const candidates=fakeCandidatesFor(sync);
  const hidden=db.hiddenTokens.filter(item=>Number(item.chainId)===Number(sync.chainId));
  const wronglyHidden=hidden.filter(item=>WalletSync.isOfficialContract(sync.chainId,item.contract));
  const restoreBanner=wronglyHidden.length?`<div class="cause-card residual"><b>Real tokens were removed by mistake</b><p class="small">An earlier version wrongly treated ${wronglyHidden.map(item=>esc(item.symbol)).join(', ')} as fake because scammers sent this wallet zero-value transfers of the real token. These are the official contracts.</p><button type="button" class="btn" onclick="restoreOfficialTokens(${Number(sync.chainId)})">Restore ${wronglyHidden.map(item=>esc(item.symbol)).join(', ')}</button></div>`:'';
  const software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
  const onchain=storedBalances(sync);
  const allRecords=candidates.flatMap(item=>item.records);
  const reconciledCount=allRecords.filter(tx=>tx.spam&&tx.reconciled).length;
  const txLink=hash=>hash?`<a href="${network.explorer}/tx/${esc(hash)}" target="_blank" rel="noopener">${esc(String(hash).slice(0,10))}…</a>`:'—';
  const cards=candidates.map(item=>{
    const spoofed=new Set(item.spoofedIds||[]);
    const done=item.records.filter(tx=>tx.spam&&tx.reconciled).length;
    const chain=onchain[item.contract];
    const softQty=software[item.contract]?software[item.contract].qty:0;
    const txRows=[...item.records].sort((a,b)=>String(b.time||b.date).localeCompare(String(a.time||a.date))).map(tx=>{
      const out=String(tx.type).toLowerCase()==='withdrawal';
      const counterparty=out?tx.to:tx.from;
      const flag=spoofed.has(tx.id)?'<span class="tag pending">Spoofed: your wallet never signed this</span>':out?'<span class="tag">Sent</span>':'<span class="tag">Received, unsolicited</span>';
      return `<tr class="${tx.spam&&tx.reconciled?'reconciled-row':''}"><td><input type="checkbox" class="fake-tx-pick" data-contract="${esc(item.contract)}" value="${Number(tx.id)}" aria-label="Select transaction"></td><td>${esc(tx.date||'')}</td><td class="${out?'negative-amount':'positive-amount'}">${out?'−':'+'}${preciseQty(tx.qty)}</td><td><span class="sync-address-link" title="${esc(counterparty||'')}">${esc(shortAddress(counterparty))}</span></td><td>${txLink(tx.txHash)}</td><td>${flag}</td><td>${tx.spam&&tx.reconciled?statusBadge('Reconciled as fake','complete'):statusBadge('Not reconciled','unavailable')}</td></tr>`;
    }).join('');
    return `<details class="fake-card ${done===item.records.length&&item.records.length?'all-done':''}"><summary><input type="checkbox" class="fake-pick" value="${esc(item.contract)}" ${item.verdict==='likely'?'checked':''} aria-label="Select token ${esc(item.symbol)}" onclick="event.stopPropagation()"><span class="fake-card-title"><b>${esc(item.symbol||'?')}</b> <span class="small">${esc(item.name)}</span> ${item.verdict==='likely'?statusBadge('Likely fake','warning'):statusBadge('Review','unavailable')}<small class="sync-meta"><a href="${network.explorer}/token/${esc(item.contract)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(shortAddress(item.contract))}</a> · ${item.reasons.map(esc).join(' · ')}</small></span><span class="fake-card-stats"><span><small>SOFTWARE</small><b>${preciseQty(softQty)}</b></span><span><small>API</small><b>${chain&&Number.isFinite(chain.qty)?preciseQty(chain.qty):'—'}</b></span><span><small>RECONCILED</small><b>${done} / ${item.records.length}</b></span></span></summary>
      <div class="tablewrap"><table class="fake-tx-table"><thead><tr><th><input type="checkbox" aria-label="Select all ${esc(item.symbol)} transactions" onchange="toggleFakeTokenPicks('${esc(item.contract)}',this.checked)"></th><th>DATE</th><th>QUANTITY</th><th>COUNTERPARTY</th><th>TX</th><th>WHAT HAPPENED</th><th>RECONCILIATION</th></tr></thead><tbody>${txRows}</tbody></table></div>
      <div class="row cause-toolbar"><button type="button" class="btn alt" onclick="reconcileFakeToken('${sync.id}','${esc(item.contract)}')">Confirm all as fake and reconcile</button><button type="button" class="link" onclick="trustToken(${Number(sync.chainId)},'${esc(item.contract)}')">Not fake: move to real tokens</button></div></details>`;
  }).join('');
  const poisoning=(sync.poisoning||[]);
  const reviewed=new Set(sync.poisoningReviewed||[]);
  const poisonKey=item=>`${item.hash}:${item.contract}:${item.counterparty}`;
  const poisonRows=poisoning.map(item=>`<tr class="${reviewed.has(poisonKey(item))?'reconciled-row':''}"><td><input type="checkbox" class="poison-pick" value="${esc(poisonKey(item))}" aria-label="Select attempt"></td><td>${esc(item.date)}</td><td><b>${esc(item.symbol)}</b>${item.official?' <span class="tag official-tag">Real token</span>':''}</td><td><span class="sync-address-link poison-address" title="${esc(item.counterparty)}">${esc(item.counterparty)}</span></td><td>${item.direction==='out'?'Fake "sent" of 0':'Fake "received" 0'}</td><td>${txLink(item.hash)}</td><td>${reviewed.has(poisonKey(item))?statusBadge('Reviewed','complete'):statusBadge('Not reviewed','unavailable')}</td></tr>`).join('');
  const poisonSection=poisoning.length?`<div class="split-block"><h3>Address-poisoning attempts <span class="tag pending">${poisoning.length}</span></h3><p class="small">Zero-value transfers of real tokens, made by scammers so a look-alike address appears in your history. Nothing moved and nothing is booked. <b>Never send to these addresses</b>; always take a recipient's address from your own saved contacts.</p><div class="tablewrap"><table><thead><tr><th></th><th>DATE</th><th>TOKEN</th><th>PLANTED LOOK-ALIKE ADDRESS</th><th>WHAT HAPPENED</th><th>TX</th><th>REVIEW</th></tr></thead><tbody>${poisonRows}</tbody></table></div><div class="row cause-toolbar"><button type="button" class="btn alt" onclick="markPoisoningReviewed('${sync.id}',true)">Mark selected reviewed</button><button type="button" class="link" onclick="markPoisoningReviewed('${sync.id}',false)">Reopen selected</button></div></div>`:(sync.stats?.zeroValue?`<div class="split-block"><h3>Address-poisoning attempts</h3><p class="small">${sync.stats.zeroValue} zero-value transfer${sync.stats.zeroValue===1?' was':'s were'} ignored in the last sync. Press <b>Re-sync</b> once to list them here.</p></div>`:'');
  const hiddenRows=hidden.map(item=>`<tr><td><b>${esc(item.symbol||'?')}</b><small class="sync-meta">${esc(item.name)}</small></td><td>${esc(shortAddress(item.contract))}</td><td>${(item.records||[]).length}</td><td>${new Date(item.hiddenAt).toLocaleDateString()}</td><td><button type="button" class="link" onclick="restoreHiddenToken(${Number(item.chainId)},'${esc(item.contract)}')">Restore</button></td></tr>`).join('');
  const summary=`<div class="split-summary"><span><b>${candidates.length}</b> fake token${candidates.length===1?'':'s'}</span><span><b>${allRecords.length}</b> fake transaction${allRecords.length===1?'':'s'}</span><span>${statusBadge(`${reconciledCount} of ${allRecords.length} reconciled`,reconciledCount===allRecords.length&&allRecords.length?'complete':'unavailable')}</span><span><b>${poisoning.length||sync.stats?.zeroValue||0}</b> poisoning attempt${(poisoning.length||sync.stats?.zeroValue||0)===1?'':'s'}</span></div>`;
  const tokenSection=candidates.length?`<div class="split-block"><h3>Fake tokens and their transactions</h3><p class="small">Open a token to check each of its transactions. <b>Confirm as fake and reconcile</b> keeps the records in the register, tagged Fake, but leaves them out of holdings, pricing and tax. <b>Remove</b> deletes them from the books and hides the token from later syncs.</p><div class="row cause-toolbar"><button type="button" class="btn alt" onclick="checkWalletBalances('${sync.id}','','fake')">Check API balances of fake tokens</button><button type="button" class="btn alt" onclick="reconcileSelectedFake('${sync.id}',true)">Confirm selected transactions as fake</button><button type="button" class="link" onclick="reconcileSelectedFake('${sync.id}',false)">Reopen selected</button><button type="button" class="btn warn" onclick="removeFakeTokens('${sync.id}')">Remove selected tokens</button></div><p id="fakeBalanceStatus" class="small" aria-live="polite"></p>${cards}</div>`:`<p class="small">${statusBadge('No suspicious tokens','complete')} in this wallet.</p>`;
  const hiddenSection=hidden.length?`<details class="cause-card"><summary><span><b>Removed tokens</b> <span class="tag">${hidden.length}</span></span><small>Hidden from syncs and balances. Restore one if it was real.</small></summary><div class="tablewrap"><table><thead><tr><th>TOKEN</th><th>CONTRACT</th><th>RECORDS</th><th>REMOVED</th><th></th></tr></thead><tbody>${hiddenRows}</tbody></table></div></details>`:'';
  return `${restoreBanner}${summary}${tokenSection}${poisonSection}${hiddenSection}`;
}
function walletSync(){
  if(syncState.selected&&!syncRecord(syncState.selected))syncState.selected=null;
  if(!syncState.selected&&db.walletSyncs.length)syncState.selected=db.walletSyncs[db.walletSyncs.length-1].id;
  const sync=syncState.selected?syncRecord(syncState.selected):null;
  const networkOptions=WalletSync.NETWORKS.map(network=>`<option value="${network.chainId}" ${sync&&Number(sync.chainId)===network.chainId?'selected':''}>${esc(network.name)}</option>`).join('');
  const keyNote=syncState.key?`<span class="small">Key held in memory for this page. <button type="button" class="link" onclick="forgetSyncKey()">Forget key</button></span>`:`<span class="small">Not saved. Kept in memory only while this page is open.</span>`;
  const walletRows=db.walletSyncs.map(item=>{
    const network=syncNetwork(item);
    const records=db.transactions.filter(tx=>WalletSync.belongsToWallet(tx,item.address,network)).length;
    const flaggedHere=new Set(fakeCandidatesFor(item).map(token=>token.contract));
    const checked=item.onchain?WalletSync.compareBalances(WalletSync.softwareBalances(db.transactions,item.address,item.chainId),storedBalances(item)).filter(row=>!flaggedHere.has(row.key)):[];
    const diffCount=checked.filter(row=>row.status==='difference').length;
    const state=!item.onchain?statusBadge('Not checked','unavailable'):diffCount?statusBadge(`${diffCount} difference${diffCount===1?'':'s'}`,'warning'):statusBadge('Balanced','complete');
    return `<tr class="${item.id===syncState.selected?'selected-row':''}"><td><a href="${network.explorer}/address/${esc(item.address)}" target="_blank" rel="noopener" class="sync-address-link" title="${esc(item.address)}">${esc(item.address.slice(0,8))}…${esc(item.address.slice(-6))}</a><small class="sync-meta">${esc(network.name)}</small></td><td>${records}</td><td>${item.lastSyncedAt?new Date(item.lastSyncedAt).toLocaleString():item.csvImportedAt?`CSV import, ${new Date(item.csvImportedAt).toLocaleString()}`:'—'}</td><td>${state}</td><td><div class="table-actions">${item.id===syncState.selected?'<span class="tag">Selected</span>':`<button type="button" class="btn alt" onclick="selectSyncedWallet('${item.id}')">Select</button>`}<button type="button" class="btn alt sync-busy-disable" onclick="resyncWallet('${item.id}')">Re-sync</button><button type="button" class="link" onclick="forgetSyncedWallet('${item.id}')">Remove</button></div></td></tr>`;
  }).join('');
  const dataset=sync?.datasetCounts?WalletSync.DATASETS.filter(item=>item.action in sync.datasetCounts).map(item=>`<li class="done"><span>${esc(item.label)}</span><b>${sync.datasetCounts[item.action]}</b></li>`).join(''):'';
  const stepHead=(n,title,text,actions='')=>`<div class="section-heading sync-step-head"><div><span class="section-eyebrow">STEP ${n}</span><h2>${title}</h2><p class="small">${text}</p></div><div class="row">${actions}</div></div>`;
  const walletSteps=sync?`
  <section class="card section" id="step-balances">${stepHead(2,'Real tokens: software vs API balance','The network coin and every token not flagged as fake: the balance in the software, the live API (on-chain) balance, and the difference.',`<button type="button" class="btn" onclick="checkWalletBalances('${sync.id}')">Check balances</button>`)}<p id="balanceStatus" class="small" aria-live="polite"></p>${syncStepBalances(sync)}</section>
  <section class="card section" id="step-fix">${stepHead(3,'Fix differences','Find what is causing each difference and fix it with one click. Every change reverses posted journal entries for audit.',`<button type="button" class="btn sync-busy-disable" onclick="findDifferenceCauses('${sync.id}')">Find causes</button>`)}${syncStepFix(sync)}</section>
  <section class="card section" id="step-fake">${stepHead(4,'Fake tokens and fake transactions','Scam tokens and address-poisoning transfers, kept apart from your real tokens. Check each transaction, then confirm and reconcile it as fake, or remove the token.')}${syncStepFake(sync)}</section>`:'';
  shell('Wallet Sync',`<section class="card sync-hero">${stepHead(1,'Sync a wallet','Paste a wallet address, or the whole Etherscan address link, and press Sync. The full history is read from the block explorer.')}
  <div class="sync-form"><div class="field sync-address"><label for="syncAddress">Wallet address or Etherscan link</label><input id="syncAddress" placeholder="0x… or https://etherscan.io/address/0x…" autocomplete="off" spellcheck="false" value="${sync?esc(sync.address):''}"></div><div class="field"><label for="syncNetwork">Network</label><select id="syncNetwork">${networkOptions}</select></div><div class="field"><label for="syncKey">Etherscan API key</label><input id="syncKey" type="password" autocomplete="off" placeholder="${syncState.key?'Key held for this page':'Paste your API key'}">${keyNote}</div><button type="button" class="btn sync-busy-disable" onclick="startWalletSync()">Sync wallet</button></div>
  <p id="syncMessage" class="sync-message" aria-live="polite"></p><ul id="syncProgress" class="sync-progress">${dataset}</ul>
  <details class="sync-detail"><summary>What is pulled from the explorer</summary><p class="small">Normal transactions with gas fees, method and nonce; internal (contract) transfers; ERC-20 token transfers with contract, name and exact decimals; ERC-721 and ERC-1155 NFTs with token IDs; and, on Ethereum, staking withdrawals and mined blocks. Failed transactions are booked as gas only. Zero-value spam transfers are ignored. History beyond Etherscan's 10,000-row limit is read in windows, and nothing is saved until every page has loaded. Use a public address only; never enter a seed phrase or private key.</p></details></section>
  ${db.walletSyncs.length?`<section class="card section"><div class="section-heading"><div><span class="section-eyebrow">SYNCED WALLETS</span><h2>Your wallets</h2></div></div><div class="tablewrap"><table><thead><tr><th>WALLET</th><th>RECORDS</th><th>LAST SYNCED</th><th>BALANCE</th><th></th></tr></thead><tbody>${walletRows}</tbody></table></div></section>`:''}
  ${walletSteps}
  <details class="card section sync-other"><summary><b>Bitcoin and Solana</b> <small>Basic sync from public APIs (balance check is on the Wallets page)</small></summary><div class="import-network-grid">
    <section class="import-network"><h3>Bitcoin</h3><p class="small">Reads up to 1,000 transactions from mempool.space.</p><div class="field"><label for="bitcoinAddress">Public Bitcoin address</label><input id="bitcoinAddress" placeholder="bc1... or legacy address" autocomplete="off"></div><button class="btn" onclick="syncBitcoinAddress()">Sync Bitcoin</button><span id="bitcoinSyncStatus" class="small" aria-live="polite"></span></section>
    <section class="import-network"><h3>Solana</h3><p class="small">Fetches confirmed history from public RPC. Older history may be unavailable.</p><div class="field"><label for="solanaAddress">Public Solana address</label><input id="solanaAddress" placeholder="Base58 public address" autocomplete="off"></div><button class="btn" onclick="syncSolanaAddress()">Sync Solana</button><span id="solanaSyncStatus" class="small" aria-live="polite"></span></section>
  </div></details>`);
  const address=document.getElementById('syncAddress');
  address.addEventListener('input',()=>{const parsed=WalletSync.parseAddressInput(address.value);if(parsed.network)document.getElementById('syncNetwork').value=String(parsed.network.chainId)});
  if(syncState.busy)document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=true);
}
async function syncBitcoinAddress(){
  const address=document.getElementById('bitcoinAddress').value.trim(),status=document.getElementById('bitcoinSyncStatus');
  if(!/^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(address)){status.textContent='Enter a valid public Bitcoin mainnet address.';return}
  const normalized=address.toLowerCase(),transactions=[];let cursor='',pages=0;
  try{
    for(;pages<40;pages++){
      status.textContent=`Fetching Bitcoin history: page ${pages+1}…`;
      const url=`https://mempool.space/api/address/${encodeURIComponent(address)}/txs${cursor?`/chain/${encodeURIComponent(cursor)}`:''}`;
      const response=await fetch(url);
      if(!response.ok)throw Error(`mempool.space HTTP ${response.status}`);
      const batch=await response.json();
      if(!Array.isArray(batch))throw Error('Bitcoin history response was not a transaction list.');
      transactions.push(...batch);
      if(batch.length<25)break;
      cursor=batch[batch.length-1]?.txid;
      if(!cursor)throw Error('Bitcoin history did not return a pagination cursor.');
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    if(pages===40&&transactions.length)throw Error('History exceeded the 1,000-transaction import limit; no rows were saved.');
    const mapped=[];
    for(const tx of transactions){
      let received=0,spent=0;
      for(const output of tx.vout||[])if(String(output.scriptpubkey_address||'').toLowerCase()===normalized)received+=Number(output.value)||0;
      for(const input of tx.vin||[])if(String(input.prevout?.scriptpubkey_address||'').toLowerCase()===normalized)spent+=Number(input.prevout?.value)||0;
      const net=received-spent;
      if(!Number.isFinite(net)||net===0)continue;
      const outgoing=spent>0,fee=outgoing?(Number(tx.fee)||0)/1e8:0;
      const date=tx.status?.block_time?new Date(Number(tx.status.block_time)*1000).toISOString().slice(0,10):new Date().toISOString().slice(0,10);
      mapped.push({date,asset:'BTC',type:net>0?'Deposit':'Withdrawal',qty:Math.abs(net)/1e8,price:0,priceCurrency:db.settings.currency,fee,feeAsset:fee>0?'BTC':undefined,priceSource:'mempool.space public address history',notes:`Bitcoin address net movement; ${tx.status?.confirmed?'confirmed':'unconfirmed'}${outgoing?'; network fee requires review':''}`,txHash:tx.txid,source:'mempool-bitcoin',sourceKey:`mempool-bitcoin:${normalized}:${tx.txid}`,wallet:address,accountId:`bitcoin:${normalized}`,network:'Bitcoin'});
    }
    const start=db.transactions.length;let added=0,duplicates=0;
    for(const tx of mapped){if(addImported(tx))added++;else duplicates++}
    const imported=db.transactions.slice(start);
    postPendingTransactions(imported);save();
    const message=`Bitcoin sync complete: ${added} added, ${duplicates} duplicates skipped. Review movements and fee allocation.`;
    render();
    const nextStatus=document.getElementById('bitcoinSyncStatus');
    if(nextStatus)nextStatus.textContent=message;
    await updateImportedPrices(imported,'bitcoinSyncStatus',message);
  }catch(error){status.textContent=`Bitcoin sync failed: ${error.message}`}
}
async function solanaRpc(method,params){
  const response=await fetch('https://api.mainnet-beta.solana.com',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  if(!response.ok)throw Error(`Solana RPC HTTP ${response.status}`);
  const data=await response.json();
  if(data.error)throw Error(data.error.message||`Solana RPC ${method} failed`);
  return data.result;
}
async function solanaAllSignatures(address,status){
  const pageSize=1000,signatures=[];
  let before='';
  while(true){
    status.textContent=`Fetching Solana signatures (${signatures.length} found)…`;
    const options={limit:pageSize,commitment:'confirmed'};
    if(before)options.before=before;
    const batch=await solanaRpc('getSignaturesForAddress',[address,options]);
    if(!Array.isArray(batch))throw Error('Solana RPC returned an invalid signature list.');
    if(!batch.length)return signatures;
    const cursor=String(batch[batch.length-1]?.signature||'');
    if(!cursor||cursor===before)throw Error('Solana RPC did not return a valid pagination cursor.');
    signatures.push(...batch);
    if(batch.length<pageSize)return signatures;
    before=cursor;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
}
async function syncSolanaAddress(){
  const address=document.getElementById('solanaAddress').value.trim(),status=document.getElementById('solanaSyncStatus');
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)){status.textContent='Enter a valid Solana public address.';return}
  try{
    const signatures=await solanaAllSignatures(address,status);
    const records=[];
    for(let i=0;i<signatures.length;i+=4){
      status.textContent=`Fetching Solana transactions ${Math.min(i+4,signatures.length)}/${signatures.length}…`;
      const batch=await Promise.all(signatures.slice(i,i+4).map(async signature=>({
        signature,
        transaction:await solanaRpc('getTransaction',[signature.signature,{encoding:'jsonParsed',commitment:'confirmed',maxSupportedTransactionVersion:0}])
      })));
      records.push(...batch);
      if(i+4<signatures.length)await new Promise(resolve=>setTimeout(resolve,150));
    }
    const unavailable=records.filter(record=>!record.transaction?.meta).length;
    const mapped=[];
    for(const {signature,transaction} of records){
      if(signature.err||!transaction?.meta)continue;
      const message=transaction.transaction?.message,meta=transaction.meta;
      const keys=(message?.accountKeys||[]).map(key=>typeof key==='string'?key:key.pubkey);
      const accountIndex=keys.indexOf(address);
      if(accountIndex<0)continue;
      const feeLamports=keys[0]===address?BigInt(String(meta.fee||0)):0n;
      const pre=BigInt(String(meta.preBalances?.[accountIndex]||0)),post=BigInt(String(meta.postBalances?.[accountIndex]||0));
      const solDelta=post-pre;
      const txid=String(signature.signature),date=dateFromAny(signature.blockTime||transaction.blockTime);
      if(solDelta!==0n)mapped.push({date,asset:'SOL',type:solDelta>0n?'Deposit':'Withdrawal',qty:Number(solDelta<0n?-solDelta:solDelta)/1e9,price:0,priceCurrency:db.settings.currency,fee:Number(feeLamports)/1e9,feeAsset:feeLamports>0n?'SOL':undefined,priceSource:'Solana public RPC',notes:'Solana native balance change; review transaction classification',txHash:txid,source:'solana-rpc',sourceKey:`solana-rpc:${address}:${txid}:SOL`,wallet:address,accountId:`solana:${address}`,network:'Solana'});
      const tokenChanges=new Map();
      const addTokenBalances=(balances,side)=>{
        for(const balance of balances||[]){
          if(balance.owner!==address||!balance.mint)continue;
          const decimals=Number(balance.uiTokenAmount?.decimals);
          if(!Number.isInteger(decimals)||decimals<0||decimals>30)continue;
          const key=balance.mint,change=tokenChanges.get(key)||{pre:0n,post:0n,decimals};
          if(change.decimals!==decimals)continue;
          change[side]+=BigInt(String(balance.uiTokenAmount?.amount||0));
          tokenChanges.set(key,change);
        }
      };
      addTokenBalances(meta.preTokenBalances,'pre');addTokenBalances(meta.postTokenBalances,'post');
      for(const [mint,change] of tokenChanges){
        const delta=change.post-change.pre;
        if(delta===0n)continue;
        const quantity=Number(delta<0n?-delta:delta)/Math.pow(10,change.decimals);
        if(!Number.isFinite(quantity)||quantity<=0)continue;
        mapped.push({date,asset:`SPL:${mint}`,type:delta>0n?'Deposit':'Withdrawal',qty:quantity,price:0,priceCurrency:db.settings.currency,notes:`Solana SPL token movement; mint ${mint}; review symbol and classification`,txHash:txid,source:'solana-rpc',sourceKey:`solana-rpc:${address}:${txid}:${mint}`,wallet:address,accountId:`solana:${address}`,network:'Solana'});
      }
    }
    const start=db.transactions.length;let added=0,duplicates=0;
    for(const tx of mapped){if(addImported(tx))added++;else duplicates++}
    const imported=db.transactions.slice(start);
    postPendingTransactions(imported);save();
    const message=`Solana sync complete: ${added} added, ${duplicates} duplicates skipped from ${signatures.length} confirmed signatures${unavailable?`; ${unavailable} transaction details unavailable from the RPC`:''}. Token mint IDs need review; older history may be unavailable from the provider.`;
    render();
    const nextStatus=document.getElementById('solanaSyncStatus');
    if(nextStatus)nextStatus.textContent=message;
    await updateImportedPrices(imported,'solanaSyncStatus',message);
  }catch(error){status.textContent=`Solana sync failed: ${error.message}`}
}

function accounts(){shell('Chart of Accounts',`<section class="card"><div class="head"><h2>Ledger accounts</h2><button class="btn" onclick="newAccount()">+ Add account</button></div><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th></tr></thead><tbody>${db.accounts.map(a=>`<tr><td>${esc(a[0])}</td><td>${esc(a[1])}</td><td>${esc(a[2])}</td></tr>`).join('')}</tbody></table></section><div class="notice">Automatic journals use the standard cash, crypto asset, fee, realized gain/loss, and rewards accounts. Movement transactions remain pending until wallet/account mapping is available.</div>`)}
function newAccount(){let c=prompt('Account code?');if(!c)return;let n=prompt('Account name?');if(!n)return;let t=prompt('Type: Asset, Liability, Equity, Income or Expense','Asset');if(t){db.accounts.push([c,n,t]);save();render()}}
function retryJournalPosting(){
  postPendingTransactions(db.transactions.filter(tx=>!activeJournalEntry(tx.id)));
  save();render();
}
function usesUSTaxProfile(){
  return /^(us|usa|united states|united states of america)$/i.test(String(db.settings.country||'').trim());
}
function usTaxDispositionRows(result,year){
  return result.sales.filter(sale=>transactionYear(sale.tx)===year).flatMap(sale=>{
    const matches=sale.matches.length?sale.matches:[{date:'',quantity:sale.qty,basis:null,type:'Unmatched'}];
    return matches.map(match=>{
      const proceeds=sale.netProceeds===null?null:sale.netProceeds*match.quantity/sale.qty;
      const gain=proceeds===null||match.basis===null?null:proceeds-match.basis;
      const term=isLongTermHolding(match.date,sale.tx.date);
      return{sale,match,proceeds,gain,term};
    });
  });
}
function usTaxIncomeRows(transactions,year){
  return transactions.filter(tx=>tx.type==='Reward'&&transactionYear(tx)===year).map(tx=>({tx,amount:transactionPrice(tx)}));
}
function downloadUsTaxCsv(){
  if(!usesUSTaxProfile()){alert('Set the tax jurisdiction to United States in Settings before exporting this report.');return}
  if(db.settings.currency!=='USD'){alert('Set the reporting currency to USD and review all valuations before exporting a US tax report.');return}
  const year=Number(db.settings.taxYear)||new Date().getFullYear();
  const result=calculateTaxResults(db.transactions,'FIFO');
  const dispositions=usTaxDispositionRows(result,year),income=usTaxIncomeRows(db.transactions,year);
  const rows=[['Tax year','Event','Asset','Quantity','Date acquired','Date sold or received','Holding period','Proceeds or income (USD)','Cost basis (USD)','Gain or loss (USD)','Status','Transaction ID']];
  for(const item of dispositions){
    const {sale,match,proceeds,gain,term}=item;
    rows.push([year,'Disposition',sale.asset,match.quantity,match.date||'Unknown',sale.tx.date,term===null?'Unclassified':term?'Long-term':'Short-term',proceeds===null?'':moneyRound(proceeds),match.basis===null?'':moneyRound(match.basis),gain===null?'':moneyRound(gain),gain===null?'Incomplete':'Estimate',sale.tx.id]);
  }
  for(const item of income){
    rows.push([year,'Recorded reward income',item.tx.asset,item.tx.qty,'',item.tx.date,'',item.amount===null?'':moneyRound(item.amount),'','',item.amount===null?'Price needed':'Review classification',item.tx.id]);
  }
  const content=rows.map(row=>row.map(value=>`"${String(value??'').replace(/"/g,'""')}"`).join(',')).join('\r\n');
  const link=document.createElement('a');
  const objectUrl=URL.createObjectURL(new Blob([content],{type:'text/csv'}));
  link.href=objectUrl;
  link.download=`apna-us-tax-estimate-${year}.csv`;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
}
function journal(){
  const entries=[...db.journalEntries].sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.id).localeCompare(String(a.id)));
  const activeCount=entries.filter(entry=>entry.status==='Posted'&&!entry.isReversal).length;
  const pending=db.transactions.filter(tx=>!activeJournalEntry(tx.id));
  const ledger=new Map(db.accounts.map(account=>[String(account[0]),{code:String(account[0]),name:String(account[1]),type:String(account[2]),debit:0,credit:0}]));
  for(const entry of entries){
    if(!['Posted','Reversed'].includes(entry.status))continue;
    for(const line of entry.lines||[]){
      const account=ledger.get(String(line.accountCode))||{code:String(line.accountCode),name:String(line.accountName||'Unlisted account'),type:'Other',debit:0,credit:0};
      account.debit+=journalAmount(line.debit||0);account.credit+=journalAmount(line.credit||0);ledger.set(account.code,account);
    }
  }
  let totalDebit=0,totalCredit=0;
  const trialRows=[...ledger.values()].map(account=>{
    const net=account.debit-account.credit;
    const debitBalance=Math.max(0,net),creditBalance=Math.max(0,-net);
    totalDebit+=debitBalance;totalCredit+=creditBalance;
    return `<tr><td>${esc(account.code)}</td><td>${esc(account.name)}</td><td>${esc(account.type)}</td><td>${moneyIn(debitBalance/100,db.settings.currency)}</td><td>${moneyIn(creditBalance/100,db.settings.currency)}</td></tr>`;
  }).join('');
  const entryRows=entries.length?entries.map(entry=>{
    const debit=(entry.lines||[]).reduce((sum,line)=>sum+journalAmount(line.debit||0),0)/100;
    const credit=(entry.lines||[]).reduce((sum,line)=>sum+journalAmount(line.credit||0),0)/100;
    return `<tr><td>${esc(entry.date)}</td><td><b>${esc(entry.id)}</b></td><td>${esc(entry.transactionId)}</td><td>${esc(entry.memo)}</td><td><span class="tag ${entry.status==='Posted'?'':'pending'}">${esc(entry.status)}</span></td><td>${esc(entry.currency)}</td><td>${moneyIn(debit,entry.currency)}</td><td>${moneyIn(credit,entry.currency)}</td></tr>`;
  }).join(''):'<tr><td colspan="8" class="empty-state">No journal entries have been posted yet.</td></tr>';
  const pendingRows=pending.length?pending.map(tx=>`<tr><td>${esc(tx.date)}</td><td>${esc(tx.asset)}</td><td>${esc(tx.type)}</td><td>${money(tx.price>0?val(tx):0)}</td><td><span class="tag pending">${esc(journalStatus(tx))}</span></td><td><button class="btn alt" onclick="editTransaction(${Number(tx.id)})">Review</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty-state">No transactions are waiting for journal posting.</td></tr>';
  const lineDetails=entries.length?entries.map(entry=>`<details class="journal-detail"><summary>${esc(entry.id)} · ${esc(entry.date)} · ${esc(entry.memo)} (${esc(entry.status)})</summary><div class="tablewrap"><table><thead><tr><th>ACCOUNT</th><th>DETAIL</th><th>DEBIT</th><th>CREDIT</th></tr></thead><tbody>${(entry.lines||[]).map(line=>`<tr><td>${esc(line.accountCode)} · ${esc(line.accountName)}</td><td>${line.asset?`${quantity(line.quantity)} ${esc(line.asset)}`:''}</td><td>${moneyIn(line.debit,entry.currency)}</td><td>${moneyIn(line.credit,entry.currency)}</td></tr>`).join('')}</tbody></table></div></details>`).join(''):'<p class="small">Posted journal lines will appear here.</p>';
  shell('General Ledger',`<div class="grid stats"><section class="card metric-card"><span class="metric-label">Posted entries</span><strong class="metric">${activeCount}</strong><span class="metric-note">Active journal entries</span></section><section class="card metric-card"><span class="metric-label">Pending transactions</span><strong class="metric">${pending.length}</strong><span class="metric-note">Need pricing, basis, or account mapping</span></section><section class="card metric-card"><span class="metric-label">Trial balance</span><strong class="metric">${totalDebit===totalCredit?'Balanced':'Out of balance'}</strong><span class="metric-note">Debits ${moneyIn(totalDebit/100,db.settings.currency)} · Credits ${moneyIn(totalCredit/100,db.settings.currency)}</span></section></div>
  <section class="card"><div class="head"><div><h2>Posting queue</h2><div class="small">Eligible imports post automatically. Retry after fixing price or transaction details.</div></div><button class="btn alt" onclick="retryJournalPosting()">Retry eligible transactions</button></div><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ASSET</th><th>TYPE</th><th>VALUE</th><th>STATUS</th><th></th></tr></thead><tbody>${pendingRows}</tbody></table></div><div class="notice">Unpriced records, unsupported types, crypto-denominated fees without a valuation, and movements needing wallet/account mapping remain unposted. They are not forced into balancing suspense entries.</div></section>
  <section class="card section"><h2>Trial balance</h2><div class="tablewrap"><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th><th>DEBIT BALANCE</th><th>CREDIT BALANCE</th></tr></thead><tbody>${trialRows}</tbody><tfoot><tr><th colspan="3">Totals</th><th>${moneyIn(totalDebit/100,db.settings.currency)}</th><th>${moneyIn(totalCredit/100,db.settings.currency)}</th></tr></tfoot></table></div></section>
  <section class="card section"><h2>Journal register</h2><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ENTRY</th><th>TX ID</th><th>MEMO</th><th>STATUS</th><th>CURRENCY</th><th>DEBITS</th><th>CREDITS</th></tr></thead><tbody>${entryRows}</tbody></table></div></section>
  <section class="card section"><h2>Journal lines</h2>${lineDetails}</section>
  <div class="notice">Entries use the current chart of accounts and selected reporting currency. This initial posting engine supports valued buys, complete-basis sells, rewards, and crypto-denominated fee transactions. It is not a certified accounting system; review the mapping and your accountant’s policies.</div>`);
}
function reportCsv(filename,headers,rows){
  const content=[headers,...rows].map(row=>row.map(value=>`"${String(value??'').replace(/"/g,'""')}"`).join(',')).join('\r\n');
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([content],{type:'text/csv'}));
  link.download=filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function reportTransactionsInRange(range,asOf){
  let transactions=[...db.transactions];
  if(!range||range==='all')return transactions.sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
  if(asOf)transactions=transactions.filter(tx=>String(tx.date||'')<=asOf);
  const end=asOf?new Date(`${asOf}T00:00:00`):new Date();
  let start;
  if(range==='ytd')start=new Date(end.getFullYear(),0,1);
  else{
    const days=range==='30d'?30:90;
    start=new Date(end.getFullYear(),end.getMonth(),end.getDate()-days);
  }
  return transactions.filter(tx=>{
    const date=new Date(`${tx.date}T00:00:00`);
    return !Number.isNaN(date.getTime())&&date>=start&&date<=end;
  }).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
}
function reportInventory(transactions){
  const inventory=new Map();
  for(const tx of transactions){
    if(tx.spam)continue;
    const asset=String(tx.asset||'').trim().toUpperCase();
    if(!asset)continue;
    const direction=flowDirection(tx);
    const feeAsset=String(tx.feeAsset||'').trim().toUpperCase();
    const fee=Number(tx.fee)||0;
    const cryptoFee=fee>0&&feeAsset&&tx.type!=='Fee';
    if(direction==='in'||direction==='out'){
      const item=inventory.get(asset)||{asset,qty:0,activity:0,sources:new Set()};
      item.qty+=direction==='in'?Number(tx.qty)||0:-(Number(tx.qty)||0);
      item.activity++;
      item.sources.add(walletSourceName(tx));
      inventory.set(asset,item);
    }
    if(cryptoFee){
      const item=inventory.get(feeAsset)||{asset:feeAsset,qty:0,activity:0,sources:new Set()};
      item.qty-=fee;
      item.activity++;
      item.sources.add(walletSourceName(tx));
      inventory.set(feeAsset,item);
    }
  }
  return [...inventory.values()].filter(item=>Math.abs(item.qty)>1e-10).map(item=>({...item,sources:[...item.sources]})).sort((a,b)=>b.qty-a.qty);
}
function reportTrialBalance(){
  const ledger=new Map(db.accounts.map(account=>[String(account[0]),{code:String(account[0]),name:String(account[1]),type:String(account[2]),debit:0,credit:0}]));
  let postedCount=0;
  for(const entry of db.journalEntries||[]){
    if(entry.status==='Posted'){
      postedCount++;
      for(const line of entry.lines||[]){
        const account=ledger.get(String(line.accountCode))||{code:String(line.accountCode),name:String(line.accountName||'Unlisted account'),type:'Other',debit:0,credit:0};
        account.debit+=(Number(line.debit)||0)*100;
        account.credit+=(Number(line.credit)||0)*100;
        ledger.set(account.code,account);
      }
    }
  }
  const rows=[...ledger.values()].map(account=>{
    const net=(account.debit-account.credit)/100;
    return {...account,debitBalance:Math.max(0,net),creditBalance:Math.max(0,-net)};
  }).filter(account=>account.debitBalance>0||account.creditBalance>0);
  const debit=rows.reduce((sum,account)=>sum+account.debitBalance,0);
  const credit=rows.reduce((sum,account)=>sum+account.creditBalance,0);
  return{rows,debit,credit,balanced:Math.abs(debit-credit)<0.005,postedCount};
}
function downloadAllTransactionsReport(transactions){
  reportCsv('apna-all-transactions-report.csv',
    ['Date','Asset','Type','Category','Quantity','Unit price','Currency','Value','Fee','From address','To address','Wallet name','Fee asset/currency','Review status','Accounting status','Reconciled','Transaction ID'],
    transactions.map(tx=>[tx.date,tx.asset,tx.type,transactionCategory(tx),tx.qty,tx.price,transactionCurrency(tx),val(tx),tx.fee,tx.from||'',tx.to||'',tx.wallet||'',tx.feeAsset||tx.feeCurrency||tx.priceCurrency||db.settings.currency,tx.status||'Needs review',journalStatus(tx),tx.reconciled?'Reconciled':'Not reconciled',tx.id]));
}
function downloadInventoryReport(inventory){
  reportCsv('apna-inventory-report.csv',
    ['Asset','Quantity','Wallet or exchange','Activity records','Unit price','Estimated value','Reporting currency'],
    inventory.map(item=>{
      const price=marketPriceFor(item.asset);
      return[item.asset,item.qty,item.sources.join('; ')||'Manual / imported',item.activity,price?.price||'',price?moneyRound(price.price*item.qty):'',db.settings.currency];
    }));
}
function downloadBalanceReport(inventory){
  reportCsv('apna-balance-report.csv',
    ['Asset','Quantity','Estimated unit price','Estimated balance','Reporting currency'],
    inventory.map(item=>{
      const price=marketPriceFor(item.asset);
      return[item.asset,item.qty,price?.price||'',price?moneyRound(price.price*item.qty):'',db.settings.currency];
    }));
}
function downloadTrialBalanceReport(){
  const trial=reportTrialBalance();
  reportCsv('apna-trial-balance.csv',
    ['Account code','Account name','Account type','Debit balance','Credit balance','Currency'],
    trial.rows.map(account=>[account.code,account.name,account.type,moneyRound(account.debitBalance),moneyRound(account.creditBalance),db.settings.currency]));
}
function applyReportFilters(){
  db.settings.reportRange=document.getElementById('reportRange')?.value||'all';
  db.settings.reportAsOf=document.getElementById('reportAsOf')?.value||'';
  save();
  render();
}
function reports(){
  const range=db.settings.reportRange||'all';
  const asOf=db.settings.reportAsOf||new Date().toISOString().slice(0,10);
  const transactions=reportTransactionsInRange(range,asOf);
  const inventory=reportInventory(transactions);
  const trial=reportTrialBalance();
  const tax=calculateTaxResults(db.transactions,db.settings.method);
  const rewardIncome=db.transactions.filter(tx=>tx.type==='Reward'&&(!asOf||String(tx.date||'')<=asOf)).reduce((sum,tx)=>sum+(transactionPrice(tx)||0),0);
  const tradingFees=db.transactions.filter(tx=>(!asOf||String(tx.date||'')<=asOf)&&Number(tx.fee)>0).reduce((sum,tx)=>{
    const fee=transactionFee(tx);
    return sum+(fee===null?0:fee);
  },0);
  const grossRecorded=transactions.reduce((sum,tx)=>sum+val(tx),0);
  const reconciled=transactions.filter(tx=>tx.reconciled===true).length;
  const needsReview=transactions.filter(tx=>tx.status!=='Reviewed').length;
  const rangeOptions=[['all','All time'],['30d','Last 30 days'],['90d','Last 90 days'],['ytd','Year to date']].map(([value,label])=>`<option value="${value}" ${range===value?'selected':''}>${label}</option>`).join('');
  const inventoryRows=inventory.length?inventory.map(item=>{
    const price=marketPriceFor(item.asset);
    return `<tr><td><b>${esc(item.asset)}</b></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${esc(item.sources.join(', ')||'Manual / imported')}</td><td>${item.activity}</td><td>${price?money(price.price):'—'}</td><td>${price?money(price.price*item.qty):'—'}</td></tr>`;
  }).join(''):'<tr><td colspan="6" class="empty-state">No inventory balances are available for this report period.</td></tr>';
  const transactionRows=transactions.length?transactions.map(tx=>`<tr><td>${esc(tx.date)}</td><td><b>${esc(tx.asset)}</b></td><td>${esc(tx.type)}</td><td>${esc(transactionCategory(tx))}</td><td>${quantity(tx.qty)}</td><td>${money(val(tx))}</td><td><span class="tag ${tx.status==='Reviewed'?'':'pending'}">${esc(tx.status||'Needs review')}</span></td><td><span class="tag ${tx.reconciled?'':'pending'}">${tx.reconciled?'Reconciled':'Not reconciled'}</span></td></tr>`).join(''):'<tr><td colspan="8" class="empty-state">No transactions match this report period.</td></tr>';
  const trialRows=trial.rows.length?trial.rows.map(account=>`<tr><td>${esc(account.code)}</td><td>${esc(account.name)}</td><td>${esc(account.type)}</td><td>${money(account.debitBalance)}</td><td>${money(account.creditBalance)}</td></tr>`).join(''):'<tr><td colspan="5" class="empty-state">No posted journal balances are available.</td></tr>';
  shell('Accounting Reports',`
    <div class="grid stats">
      <section class="card metric-card"><span class="metric-label">Transactions</span><strong class="metric">${transactions.length}</strong><span class="metric-note">${reconciled} reconciled · ${needsReview} need review</span></section>
      <section class="card metric-card"><span class="metric-label">Inventory assets</span><strong class="metric">${inventory.length}</strong><span class="metric-note">Estimated net positions</span></section>
      <section class="card metric-card"><span class="metric-label">Gross recorded value</span><strong class="metric">${money(grossRecorded)}</strong><span class="metric-note">Selected reporting period</span></section>
      <section class="card metric-card"><span class="metric-label">Trial balance</span><strong class="metric">${trial.postedCount?trial.balanced?'Balanced':'Out of balance':'No postings'}</strong><span class="metric-note">${money(trial.debit)} debits · ${money(trial.credit)} credits</span></section>
    </div>
    <section class="card">
      <div class="head"><div><span class="section-eyebrow">REPORT CONTROLS</span><h2>Inventory and transaction period</h2></div></div>
      <div class="formgrid">
        <div class="field"><label for="reportRange">Date range</label><select id="reportRange">${rangeOptions}</select></div>
        <div class="field"><label for="reportAsOf">As of date</label><input id="reportAsOf" type="date" value="${esc(asOf)}"></div>
      </div>
      <div class="row"><button class="btn" type="button" onclick="applyReportFilters()">Apply filters</button><button class="btn alt" type="button" onclick="print()">Print report</button></div>
    </section>
    <section class="card section" id="balance-report">
      <div class="head"><div><span class="section-eyebrow">BALANCE REPORT</span><h2>Crypto asset balances</h2><p class="small">Estimated net crypto quantities as of ${esc(asOf)}.</p></div><button class="btn alt" type="button" onclick="downloadBalanceReport(reportInventory(reportTransactionsInRange('${range}','${asOf}')))">Export CSV</button></div>
      <div class="tablewrap"><table><thead><tr><th>ASSET</th><th>QUANTITY</th><th>WALLET / EXCHANGE</th><th>ACTIVITY</th><th>UNIT PRICE (${esc(db.settings.currency)})</th><th>EST. VALUE (${esc(db.settings.currency)})</th></tr></thead><tbody>${inventoryRows}</tbody></table></div>
    </section>
    <section class="card section" id="all-transactions-report">
      <div class="head"><div><span class="section-eyebrow">ALL TRANSACTIONS REPORT</span><h2>Transaction register</h2><p class="small">${transactions.length} records in the selected period.</p></div><button class="btn alt" type="button" onclick="downloadAllTransactionsReport(reportTransactionsInRange('${range}','${asOf}'))">Export CSV</button></div>
      <div class="tablewrap"><table><thead><tr><th>DATE</th><th>ASSET</th><th>TYPE</th><th>CATEGORY</th><th>QUANTITY</th><th>RECORDED VALUE</th><th>REVIEW</th><th>RECONCILIATION</th></tr></thead><tbody>${transactionRows}</tbody></table></div>
    </section>
    <section class="card section" id="inventory-report">
      <div class="head"><div><span class="section-eyebrow">INVENTORY REPORT</span><h2>Asset inventory by quantity</h2><p class="small">Net units and source activity for each asset.</p></div><button class="btn alt" type="button" onclick="downloadInventoryReport(reportInventory(reportTransactionsInRange('${range}','${asOf}')))">Export CSV</button></div>
      <div class="tablewrap"><table><thead><tr><th>ASSET</th><th>INVENTORY QUANTITY</th><th>SOURCE</th><th>ACTIVITY</th><th>UNIT PRICE (${esc(db.settings.currency)})</th><th>EST. VALUE (${esc(db.settings.currency)})</th></tr></thead><tbody>${inventoryRows}</tbody></table></div>
    </section>
    <section class="card section" id="crypto-accounting-reports">
      <div class="head"><div><span class="section-eyebrow">CRYPTO ACCOUNTING REPORTS</span><h2>Ledger and income summaries</h2></div><button class="btn alt" type="button" onclick="downloadTrialBalanceReport()">Export trial balance CSV</button></div>
      <div class="grid stats">
        <div class="card"><div class="muted">Reward income candidates</div><div class="metric">${money(rewardIncome)}</div></div>
        <div class="card"><div class="muted">Recorded fees</div><div class="metric">${money(tradingFees)}</div></div>
        <div class="card"><div class="muted">Realized gain / loss</div><div class="metric">${money(tax.totalGain)}</div></div>
        <div class="card"><div class="muted">Incomplete cost-basis sales</div><div class="metric">${tax.unknownBasisCount}</div></div>
      </div>
      <h3 style="margin-top:18px">Trial balance</h3>
      <div class="tablewrap"><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th><th>DEBIT BALANCE</th><th>CREDIT BALANCE</th></tr></thead><tbody>${trialRows}</tbody><tfoot><tr><th colspan="3">Totals</th><th>${money(trial.debit)}</th><th>${money(trial.credit)}</th></tr></tfoot></table></div>
      <p><a class="btn alt" href="journal.html">Open General Ledger</a> <a class="btn alt" href="tax.html">Open Crypto Tax</a></p>
    </section>
    <div class="notice">Balance and inventory quantities are estimates from recorded activity. Recorded prices and Binance quotes may be incomplete. Trial balance and tax summaries remain subject to accounting and tax professional review.</div>
  `);
}
function tax(){
  const usProfile=usesUSTaxProfile(),currentYear=new Date().getFullYear();
  const years=[...new Set([currentYear,Number(db.settings.taxYear)||currentYear,...db.transactions.map(transactionYear).filter(Boolean)])].sort((a,b)=>b-a);
  const selectedYear=Number(db.settings.taxYear)||currentYear;
  const currencyReady=!usProfile||db.settings.currency==='USD';
  const method=usProfile?'FIFO':db.settings.method;
  const result=calculateTaxResults(db.transactions,method);
  const sales=usProfile?(currencyReady?result.sales.filter(sale=>transactionYear(sale.tx)===selectedYear):[]):result.sales;
  const dispositions=usProfile&&currencyReady?usTaxDispositionRows(result,selectedYear):[];
  const income=usProfile?(currencyReady?usTaxIncomeRows(db.transactions,selectedYear):[]):[];
  const incomeTotal=income.reduce((sum,item)=>sum+(item.amount||0),0);
  const incomeMissingCount=income.filter(item=>item.amount===null).length;
  const totalProceeds=usProfile?sales.reduce((sum,sale)=>sum+(sale.netProceeds||0),0):result.totalProceeds;
  const totalBasis=usProfile?sales.reduce((sum,sale)=>sum+sale.costBasis,0):result.totalKnownBasis;
  const completeSales=sales.filter(sale=>sale.complete);
  const totalGain=usProfile?completeSales.reduce((sum,sale)=>sum+sale.gain,0):result.totalGain;
  const completeCount=usProfile?completeSales.length:result.completeCount;
  const missingPriceCount=usProfile?sales.filter(sale=>sale.grossProceeds===null).length:result.missingPriceCount;
  const unknownBasisCount=usProfile?sales.filter(sale=>sale.unknownQty>1e-10).length:result.unknownBasisCount;
  const shortGain=dispositions.filter(item=>item.term===false&&item.gain!==null).reduce((sum,item)=>sum+item.gain,0);
  const longGain=dispositions.filter(item=>item.term===true&&item.gain!==null).reduce((sum,item)=>sum+item.gain,0);
  const proceedsNote=usProfile?`${selectedYear} tax year · net of recorded fees`:missingPriceCount?`${missingPriceCount} sale${missingPriceCount===1?'':'s'} missing a usable price`:`${sales.length} recorded sale${sales.length===1?'':'s'}`;
  const basisNote=unknownBasisCount?`${unknownBasisCount} disposal${unknownBasisCount===1?'':'s'} with unknown basis`:'Matched from recorded acquisition lots';
  const gainLabel=!result.supported?'Method unsupported':!sales.length?'No disposals':completeCount?money(totalGain):'Incomplete';
  const gainNote=usProfile?`${money(shortGain)} short-term · ${money(longGain)} long-term`:!result.supported?'Select FIFO, LIFO or Average Cost':`${completeCount} of ${sales.length} disposals fully calculated`;
  const legacyRows=sales.length?sales.map(sale=>{
    const fee=sale.fee===null?statusBadge('Not available'):money(sale.fee);
    const basis=sale.unknownQty>1e-10?(sale.costBasis?`${money(sale.costBasis)} known · ${quantity(sale.unknownQty)} ${esc(sale.asset)} unknown`:`Unknown · ${quantity(sale.unknownQty)} ${esc(sale.asset)}`):money(sale.costBasis);
    const gain=sale.complete?money(sale.gain):'Incomplete';
    const status=sale.complete?'Calculated':sale.unknownQty>1e-10?'Missing cost basis':sale.grossProceeds===null?'Missing proceeds price':'Fee not valued';
    return `<tr><td>${esc(sale.tx.date)}</td><td><b>${esc(sale.asset)}</b></td><td>${quantity(sale.qty)} ${esc(sale.asset)}</td><td>${sale.grossProceeds===null?statusBadge('Not available'):money(sale.grossProceeds)}</td><td>${fee}</td><td>${sale.netProceeds===null?statusBadge('Not available'):money(sale.netProceeds)}</td><td>${basis}</td><td>${gain}</td><td><span class="tag ${sale.complete?'':'pending'}">${status}</span></td></tr>`;
  }).join(''):'<tr><td colspan="9" class="empty-state">No Sell transactions recorded. Only explicit Sell records count as disposals; withdrawals are treated as possible transfers.</td></tr>';
  const dispositionRows=dispositions.length?dispositions.map(item=>{
    const term=item.term===null?'Unclassified':item.term?'Long-term':'Short-term';
    const status=item.gain===null?'Needs price or basis review':'Estimate';
    return `<tr><td>${esc(item.match.date||'Unknown')}</td><td>${esc(item.sale.tx.date)}</td><td><b>${esc(item.sale.asset)}</b></td><td>${quantity(item.match.quantity)} ${esc(item.sale.asset)}</td><td>${term}</td><td>${item.proceeds===null?statusBadge('Not available'):money(item.proceeds)}</td><td>${item.match.basis===null?'Unknown':money(item.match.basis)}</td><td>${item.gain===null?'Incomplete':money(item.gain)}</td><td><span class="tag ${item.gain===null?'pending':''}">${status}</span></td></tr>`;
  }).join(''):'<tr><td colspan="9" class="empty-state">No matched disposals for this tax year.</td></tr>';
  const incomeRows=income.length?income.map(item=>`<tr><td>${esc(item.tx.date)}</td><td><b>${esc(item.tx.asset)}</b></td><td>${quantity(item.tx.qty)} ${esc(item.tx.asset)}</td><td>${item.amount===null?statusBadge('Not available'):money(item.amount)}</td><td><span class="tag ${item.amount===null?'pending':''}">${item.amount===null?'Needs valuation':'Review classification'}</span></td></tr>`).join(''):'<tr><td colspan="5" class="empty-state">No Reward transactions recorded for this tax year.</td></tr>';
  const feeUnknown=sales.filter(sale=>sale.fee===null).length;
  const unreviewed=sales.filter(sale=>sale.tx.status!=='Reviewed').length;
  const warningParts=[];
  if(usProfile){
    warningParts.push('US federal estimate only. The CSV is a workpaper, not Form 8949, Schedule D, a tax return, or tax advice.');
    warningParts.push('Lots are separated by recorded account. Basis continuity is estimated only for matched same-hash wallet transfers with matching asset/event and near-equal quantity; transfer lot allocation follows acquisition order. Unmatched movements, exact-lot identification, and 1099-DA reconciliation still require review. Do not file this estimate as-is.');
    warningParts.push('Recorded Reward transactions are shown as ordinary-income candidates at their entered fair market value. Confirm the type, receipt date/time, USD valuation, and tax treatment; other income types are not automatically included.');
    warningParts.push('Crypto-denominated network fees may be separate taxable dispositions and are not included in this report. Review fee events and missing/unknown basis manually.');
    if(!currencyReady)warningParts.push('Set the workspace reporting currency to USD and enter reviewed USD values before calculating or exporting a US report.');
    if(unknownBasisCount)warningParts.push('Some dispositions have unknown cost basis because acquisition records are missing or deposits have not been reconciled.');
    if(missingPriceCount)warningParts.push('Some disposals lack a usable USD proceeds value.');
    if(incomeMissingCount)warningParts.push(`${incomeMissingCount} recorded Reward transaction${incomeMissingCount===1?'':'s'} need a USD valuation before income can be estimated.`);
    if(feeUnknown)warningParts.push('Some sale fees are not valued in USD and are excluded from proceeds.');
    if(unreviewed)warningParts.push(`${unreviewed} disposal${unreviewed===1?'':'s'} still need review.`);
  }else{
    if(!result.supported)warningParts.push('The saved cost-basis method is unsupported. Choose FIFO, LIFO or Average Cost to calculate results.');
    if(missingPriceCount)warningParts.push('Some sale prices are missing or in a different currency from the current reporting currency.');
    if(unknownBasisCount)warningParts.push('Deposits, missing-price acquisitions, or insufficient purchase history leave some units without a known cost basis.');
    if(feeUnknown)warningParts.push('Some fees are recorded in a crypto asset (for Etherscan, usually ETH) and are excluded until valued in the reporting currency.');
    if(unreviewed)warningParts.push(`${unreviewed} disposal${unreviewed===1?'':'s'} still need review; included in these estimates.`);
    warningParts.push('To calculate results, use Transactions > Edit to classify confirmed sales as Sell and enter their unit prices. Verify acquisition types and prices; do not mark self-transfers as sales.');
    warningParts.push('Deposits without a matching wallet transfer are incoming lots with unknown basis. Withdrawals are not treated as disposals; matched transfer events move recorded lots between accounts, but unmatched transfers and fee allocation remain unresolved.');
    warningParts.push('Legacy prices without currency metadata are assumed to be USD. Use this estimate for review only, not tax filing; jurisdiction rules may differ.');
  }
  const methodOptions=costBasisMethods.map(value=>`<option ${value===db.settings.method?'selected':''}>${value}</option>`).join('');
  const unsupportedOption=!costBasisMethods.includes(db.settings.method)?`<option selected disabled>${esc(db.settings.method)} (not supported)</option>`:'';
  const yearOptions=years.map(year=>`<option value="${year}" ${year===selectedYear?'selected':''}>${year}</option>`).join('');
  const stats=`<div class="grid stats ${usProfile?'us-tax-stats':''}">
    <div class="card"><div class="muted">${usProfile?'Disposals recorded': 'Disposals recorded'}</div><div class="metric">${sales.length}</div><div class="metric-note">${usProfile?`${selectedYear} tax year`:'Explicit Sell records'}</div></div>
    <div class="card"><div class="muted">${usProfile?'Net proceeds':'Gross sale proceeds'}</div><div class="metric">${currencyReady?money(totalProceeds):'USD required'}</div><div class="metric-note">${esc(proceedsNote)}</div></div>
    <div class="card"><div class="muted">Known cost basis</div><div class="metric">${currencyReady?money(totalBasis):'USD required'}</div><div class="metric-note">${esc(basisNote)}</div></div>
    <div class="card"><div class="muted">Realized gain / loss</div><div class="metric">${currencyReady?(completeCount===sales.length&&sales.length?gainLabel:completeCount?statusBadge(`Partial · ${gainLabel}`,'warning'):gainLabel):'USD required'}</div><div class="metric-note">${esc(gainNote)}</div></div>
    ${usProfile?`<div class="card"><div class="muted">Recorded reward income</div><div class="metric">${currencyReady?money(incomeTotal):'USD required'}</div><div class="metric-note">${incomeMissingCount?`${incomeMissingCount} need valuation`:'Ordinary-income candidates · review classification'}</div></div>`:''}
  </div>`;
  const taxControls=usProfile
    ?`<form id="usTaxYearForm" class="tax-method"><label for="usTaxYear">Tax year</label><select id="usTaxYear" name="year">${yearOptions}</select><button class="btn alt" type="submit">View year</button><button class="btn alt" type="button" onclick="downloadUsTaxCsv()">Export US tax workpaper CSV</button></form>`
    :`<form id="taxMethodForm" class="tax-method"><label for="taxMethod">Cost-basis method</label><select id="taxMethod" name="method">${unsupportedOption}${methodOptions}</select><button class="btn alt" type="submit">Apply method</button><span class="small">Tax treatment depends on your jurisdiction; confirm an eligible method with a tax professional.</span></form>`;
  const taxContent=usProfile
    ?`${currencyReady?'':`<div class="notice">US reports require USD amounts. The current workspace currency is ${esc(db.settings.currency)}; change it in Settings and review values before using this report.</div>`}
      <section class="card tax-workspace"><div class="section-heading"><div><span class="section-eyebrow">US FEDERAL TAX WORKPAPER</span><h2>${selectedYear} digital-asset activity</h2><p class="small">Capital disposals are estimated using FIFO. Reward entries are listed separately as income candidates.</p></div></div>${taxControls}
      <h3>Capital dispositions</h3><div class="tablewrap"><table class="tax-table"><thead><tr><th>DATE ACQUIRED</th><th>DATE SOLD</th><th>ASSET</th><th>QUANTITY</th><th>TERM</th><th>PROCEEDS</th><th>BASIS</th><th>GAIN / LOSS</th><th>STATUS</th></tr></thead><tbody>${dispositionRows}</tbody></table></div>
      <div class="grid stats"><div class="card"><div class="muted">Short-term known gain/loss</div><div class="metric">${currencyReady?money(shortGain):'USD required'}</div></div><div class="card"><div class="muted">Long-term known gain/loss</div><div class="metric">${currencyReady?money(longGain):'USD required'}</div></div></div>
      <h3 class="section">Recorded reward income</h3><div class="tablewrap"><table><thead><tr><th>DATE RECEIVED</th><th>ASSET</th><th>QUANTITY</th><th>RECORDED FMV</th><th>REVIEW</th></tr></thead><tbody>${incomeRows}</tbody></table></div>
      <div class="notice tax-notice">${warningParts.map(part=>`<p>${esc(part)}</p>`).join('')}<p>References: <a href="https://www.irs.gov/filing/digital-assets" target="_blank" rel="noopener">IRS Digital Assets guidance</a> · <a href="https://www.irs.gov/publications/p544" target="_blank" rel="noopener">IRS Publication 544</a> · <a href="https://www.irs.gov/irb/2024-31_IRB#REV-PROC-2024-28" target="_blank" rel="noopener">IRS Rev. Proc. 2024-28 (basis allocation)</a></p></div></section>`
    :`<section class="card tax-workspace"><div class="section-heading"><div><span class="section-eyebrow">REALIZED ACTIVITY</span><h2>Proceeds and cost-basis matching</h2><p class="small">Calculations use ${esc(db.settings.currency)} and the saved transaction history.</p></div></div>${taxControls}<div class="tablewrap"><table class="tax-table"><thead><tr><th>DATE</th><th>ASSET</th><th>QUANTITY</th><th>GROSS PROCEEDS</th><th>VALUED FEES</th><th>NET PROCEEDS</th><th>COST BASIS</th><th>GAIN / LOSS</th><th>STATUS</th></tr></thead><tbody>${legacyRows}</tbody></table></div><div class="notice tax-notice">${warningParts.map(part=>`<p>${esc(part)}</p>`).join('')}</div></section>`;
  shell('Crypto Tax',`${stats}${taxContent}<section class="card section"><h2>Tax workspace</h2><div class="report"><span>Tax jurisdiction</span><b>${esc(db.settings.country)}</b></div><p class="small">Results are review estimates. Taxable events, entity rules, elections, foreign-currency conversion, and tax owed are not determined here. Confirm classifications and calculations with a qualified tax professional.</p></section>`);
  const yearForm=document.getElementById('usTaxYearForm');
  if(yearForm)yearForm.onsubmit=e=>{
    e.preventDefault();
    db.settings.taxYear=Number(new FormData(e.currentTarget).get('year'));
    save();render();
  };
  const methodForm=document.getElementById('taxMethodForm');
  if(methodForm)methodForm.onsubmit=e=>{
    e.preventDefault();
    const selected=new FormData(e.currentTarget).get('method');
    if(!costBasisMethods.includes(selected)){alert('Choose FIFO, LIFO or Average Cost.');return}
    const methodChanged=db.settings.method!==selected;
    db.settings.method=selected;
    if(methodChanged)rebuildPostedSales();
    save();render();
  };
}
function settings(){const unsupportedMethod=!costBasisMethods.includes(db.settings.method)?`<option selected disabled>${esc(db.settings.method)} (not supported by calculator)</option>`:'';shell('Settings',`<section class="card"><h2>Workspace configuration</h2><form id="prefs"><div class="field"><label>Organization</label><input name="org" value="${esc(db.settings.org)}" required></div><div class="formgrid"><div class="field"><label>Currency</label><select name="currency">${['USD','PKR','EUR','GBP','CAD','AUD'].map(c=>`<option ${c===db.settings.currency?'selected':''}>${c}</option>`).join('')}</select></div><div class="field"><label>Cost-basis method</label><select name="method">${unsupportedMethod}${costBasisMethods.map(c=>`<option ${c===db.settings.method?'selected':''}>${c}</option>`).join('')}</select><span class="small">Available methods are FIFO, LIFO and Average Cost. Jurisdiction rules may restrict your choice.</span></div></div><div class="field"><label>Tax jurisdiction</label><input name="country" value="${esc(db.settings.country)}"></div><button class="btn">Save settings</button></form></section><section class="card section"><h2>Data controls</h2><p class="muted">Reset transactions deletes every transaction, journal entry and wallet (wallet profiles, synced wallets and removed or trusted token lists) from all tabs. Settings, the chart of accounts and price mappings are kept. This cannot be undone, so back up first from Import / Export.</p><button class="btn warn" onclick="resetData()">Reset transactions</button></section>`);prefs.onsubmit=e=>{e.preventDefault();let f=new FormData(prefs);const method=f.get('method')||db.settings.method,methodChanged=method!==db.settings.method,taxYear=db.settings.taxYear;db.settings={org:f.get('org'),currency:f.get('currency'),method,country:f.get('country')};if(taxYear)db.settings.taxYear=taxYear;if(methodChanged)rebuildPostedSales();save();render()}}
function backup(){let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(db,null,2)],{type:'application/json'}));a.download='apna-subledger-backup.json';a.click()}
function restoreBackup(e){
  const input=e.currentTarget;
  const file=input.files?.[0];
  if(!file)return;
  const reader=new FileReader();
  reader.onload=()=>{
    let validation;
    try{validation=SubledgerIntegrity.validateBackup(JSON.parse(reader.result))}
    catch(error){validation={valid:false,errors:[`Could not read backup JSON: ${error.message}`],findings:[],legacy:false,candidate:null}}
    showBackupValidation(validation);
    input.value='';
  };
  reader.onerror=()=>showBackupValidation({valid:false,errors:['The selected backup file could not be read.'],findings:[],legacy:false,candidate:null});
  reader.readAsText(file);
}
function showBackupValidation(validation){
  document.getElementById('backupValidationDialog')?.remove();
  const errors=validation.errors.map(message=>`<li class="integrity-error">${esc(message)}</li>`).join('');
  const findings=validation.findings.map(item=>`<li class="integrity-${esc(item.severity)}"><b>${esc(item.code)}</b> — ${esc(item.message)}</li>`).join('');
  const summary=validation.valid
    ?`<p class="backup-validation-summary"><b>Backup structure is valid.</b> ${validation.legacy?'Legacy format detected; missing wallets/journal arrays will default to empty in the restore candidate.':'Current workspace arrays are present.'} Candidate contains ${validation.candidate.transactions.length} transaction rows, ${validation.candidate.accounts.length} accounts, ${validation.candidate.wallets.length} wallets, and ${validation.candidate.journalEntries.length} journal entries. ${validation.findings.length?`${validation.findings.length} integrity finding(s) need review.`:'No integrity findings.'}</p>`
    :'<p class="backup-validation-summary integrity-error"><b>Backup cannot be restored.</b> Resolve the structural validation errors and choose the file again.</p>';
  document.body.insertAdjacentHTML('beforeend',`<dialog id="backupValidationDialog" class="backup-validation-dialog" aria-labelledby="backupValidationTitle"><h2 id="backupValidationTitle">Backup validation preview</h2>${summary}${errors?`<h3>Validation errors</h3><ul class="integrity-findings">${errors}</ul>`:''}${findings?`<h3>Integrity findings</h3><ul class="integrity-findings">${findings}</ul>`:'<p class="small">No integrity findings were reported.</p>'}<p class="small">The current workspace remains unchanged until you choose Restore backup. Findings are not automatically repaired.</p><div class="actions"><button type="button" class="btn alt" onclick="document.getElementById('backupValidationDialog').close()">Cancel</button>${validation.valid?'<button type="button" class="btn warn" id="confirmBackupRestore">Restore backup</button>':''}</div></dialog>`);
  const dialog=document.getElementById('backupValidationDialog');
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
  if(validation.valid)document.getElementById('confirmBackupRestore').onclick=()=>{
    const previous=db;
    try{
      db=validation.candidate;
      save();
      dialog.close();dialog.remove();render();
    }catch(error){
      db=previous;
      const message=document.createElement('p');message.className='integrity-error';message.textContent=`Restore was not saved: ${error.message}. The current workspace is still active.`;
      dialog.querySelector('.actions').before(message);
    }
  };
}
function checkWorkspaceIntegrity(){
  const findings=SubledgerIntegrity.inspectWorkspace(db);
  document.getElementById('workspaceIntegrityDialog')?.remove();
  const list=findings.map(item=>`<li class="integrity-${esc(item.severity)}"><b>${esc(item.code)}</b> — ${esc(item.message)}</li>`).join('');
  document.body.insertAdjacentHTML('beforeend',`<dialog id="workspaceIntegrityDialog" class="backup-validation-dialog" aria-labelledby="workspaceIntegrityTitle"><h2 id="workspaceIntegrityTitle">Workspace integrity check</h2><p class="backup-validation-summary">${findings.length?`${findings.length} finding(s) reported. This check is read-only; no records were changed.`:'No integrity findings. This check is read-only; no records were changed.'}</p>${list?`<ul class="integrity-findings">${list}</ul>`:'<p class="small">No duplicate IDs or source keys, missing journal references, or unbalanced journal entries were found.</p>'}<div class="actions"><button type="button" class="btn alt" onclick="document.getElementById('workspaceIntegrityDialog').close()">Close</button></div></dialog>`);
  const dialog=document.getElementById('workspaceIntegrityDialog');
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function resetData(){
  if(!confirm(`Delete all ${db.transactions.length} transaction${db.transactions.length===1?'':'s'}, ${db.journalEntries.length} journal entr${db.journalEntries.length===1?'y':'ies'} and every wallet (${db.wallets.length} wallet profile${db.wallets.length===1?'':'s'}, ${db.walletSyncs.length} synced wallet${db.walletSyncs.length===1?'':'s'}, removed and trusted token lists)?\n\nSettings, the chart of accounts and price mappings are kept. This cannot be undone; download a backup from Import / Export first if you may need this data.`))return;
  Object.assign(db,{transactions:[],journalEntries:[],wallets:[],walletSyncs:[],hiddenTokens:[],trustedTokens:[]});
  save();render();
}
function walletProfileNetwork(wallet){
  return evmNetworks.find(item=>item.id===wallet.network)||({bitcoin:{name:'Bitcoin',nativeAsset:'BTC'},solana:{name:'Solana',nativeAsset:'SOL'}}[wallet.network]||null);
}
function walletProfileTransactions(wallet){
  const network=walletProfileNetwork(wallet);
  return db.transactions.filter(tx=>{
    const sameAddress=wallet.network==='solana'?String(tx.wallet||'')===String(wallet.address||''):String(tx.wallet||'').toLowerCase()===String(wallet.address||'').toLowerCase();
    if(!sameAddress)return false;
    if(network?.chainId&&tx.chainId&&Number(tx.chainId)!==Number(network.chainId))return false;
    if(network?.name&&tx.network&&tx.network!==network.name)return false;
    return true;
  });
}
function walletSoftwareBalance(wallet){
  const token=String(wallet.token||'').trim().toUpperCase();
  const mint=String(wallet.tokenAddress||'').trim();
  const matching=walletProfileTransactions(wallet).filter(tx=>{
    const rawAsset=String(tx.asset||'').trim(),asset=rawAsset.toUpperCase();
    if(wallet.network==='solana'&&mint)return rawAsset===`SPL:${mint}`||String(tx.tokenMint||'')===mint;
    if(asset!==token)return false;
    if(mint&&evmNetworks.some(item=>item.id===wallet.network)&&tx.tokenContract&&String(tx.tokenContract).toLowerCase()!==mint.toLowerCase())return false;
    return true;
  });
  let qty=0;
  for(const tx of matching){
    const direction=flowDirection(tx);
    if(direction==='in')qty+=numeric(tx.qty);
    if(direction==='out')qty-=numeric(tx.qty);
    if(Number(tx.fee)>0&&String(tx.feeAsset||'').toUpperCase()===token&&tx.type!=='Fee'&&String(tx.source||'').startsWith('etherscan-'))qty-=numeric(tx.fee);
  }
  return{qty,count:matching.length};
}
function walletApiBalanceSnapshot(wallet){
  const balance=Number(wallet.apiBalance),checkedAt=String(wallet.apiBalanceCheckedAt||'');
  if(!Number.isFinite(balance)||!Number.isFinite(Date.parse(checkedAt)))return null;
  return{balance,checkedAt};
}
async function fetchWalletApiBalance(wallet,key=''){
  const network=walletProfileNetwork(wallet);
  if(!network)throw Error('Unsupported wallet network.');
  const address=String(wallet.address||'').trim();
  const token=String(wallet.token||'').trim().toUpperCase();
  const tokenAddress=String(wallet.tokenAddress||'').trim();
  if(wallet.network==='bitcoin'){
    if(!/^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(address))throw Error('Enter a valid public Bitcoin mainnet address.');
    if(token!=='BTC'||tokenAddress)throw Error('Bitcoin API balance supports BTC only.');
    const response=await fetch(`https://mempool.space/api/address/${encodeURIComponent(address)}`);
    if(!response.ok)throw Error(`mempool.space HTTP ${response.status}`);
    const data=await response.json();
    const stats=[data.chain_stats,data.mempool_stats].filter(Boolean);
    const sats=stats.reduce((sum,item)=>sum+numeric(item.funded_txo_sum)-numeric(item.spent_txo_sum),0);
    return sats/1e8;
  }
  if(wallet.network==='solana'){
    if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))throw Error('Enter a valid public Solana address.');
    if(tokenAddress){
      const result=await solanaRpc('getTokenAccountsByOwner',[address,{mint:tokenAddress},{encoding:'jsonParsed',commitment:'confirmed'}]);
      if(!Array.isArray(result?.value))throw Error('Solana RPC returned an invalid token balance.');
      return result.value.reduce((sum,account)=>{
        const amount=account.account?.data?.parsed?.info?.tokenAmount;
        const value=Number(amount?.uiAmountString);
        return sum+(Number.isFinite(value)?value:0);
      },0);
    }
    if(token!=='SOL')throw Error('For a non-SOL token, enter its mint address.');
    const result=await solanaRpc('getBalance',[address,{commitment:'confirmed'}]);
    if(!Number.isFinite(Number(result?.value)))throw Error('Solana RPC returned an invalid native balance.');
    return Number(result.value)/1e9;
  }
  if(!/^0x[a-fA-F0-9]{40}$/.test(address))throw Error('Enter a valid public EVM address.');
  if(!key)throw Error('Enter an Etherscan API key to check this EVM balance.');
  if(tokenAddress&&!/^0x[a-fA-F0-9]{40}$/.test(tokenAddress))throw Error('Enter a valid ERC-20 token contract address.');
  if(!tokenAddress&&token!==network.nativeAsset)throw Error(`No token contract entered. For this network's native balance, use ${network.nativeAsset} or enter an ERC-20 contract address.`);
  const url=new URL('https://api.etherscan.io/v2/api');
  const params={chainid:String(network.chainId),module:'account',action:tokenAddress?'tokenbalance':'balance',address,tag:'latest',apikey:key};
  if(tokenAddress)params.contractaddress=tokenAddress;
  Object.entries(params).forEach(([name,value])=>url.searchParams.set(name,value));
  const response=await fetch(url.toString());
  if(!response.ok)throw Error(`Etherscan HTTP ${response.status}`);
  const data=await response.json();
  if(data.status!=='1'||!/^\d+$/.test(String(data.result)))throw Error(data.result||data.message||'Etherscan returned an invalid balance.');
  const decimals=tokenAddress?Number(wallet.decimals):18;
  if(!Number.isInteger(decimals)||decimals<0||decimals>255)throw Error('Token decimals must be between 0 and 255.');
  return Number(data.result)/Math.pow(10,decimals);
}
async function checkWalletApiBalance(id,keyOverride){
  const wallet=db.wallets.find(item=>Number(item.id)===Number(id));
  if(!wallet)return false;
  let key=String(keyOverride||'');
  if(wallet.network!=='bitcoin'&&wallet.network!=='solana'){
    if(typeof keyOverride==='undefined'){
      key=prompt('Enter a newly rotated Etherscan API key for this request only. The previously shared key should be revoked; this key is not saved:')||'';
      if(!key)return false;
    }else if(!key)return false;
  }
  const resultElement=document.getElementById(`wallet-api-${Number(id)}`)||document.getElementById(`overview-wallet-api-${Number(id)}`);
  const checkedAtElement=document.getElementById(`wallet-api-checked-${Number(id)}`)||document.getElementById(`overview-wallet-checked-${Number(id)}`);
  const statusElement=document.getElementById(`wallet-api-status-${Number(id)}`)||document.getElementById(`overview-wallet-status-${Number(id)}`);
  if(!resultElement)return false;
  if(statusElement)statusElement.textContent='Checking…';
  try{
    const balance=await fetchWalletApiBalance(wallet,key);
    wallet.apiBalance=balance;
    wallet.apiBalanceCheckedAt=new Date().toISOString();
    save();
    resultElement.textContent=`${quantity(balance)} ${wallet.token}`;
    if(checkedAtElement)checkedAtElement.textContent=`Checked ${new Date(wallet.apiBalanceCheckedAt).toLocaleString()}`;
    if(statusElement)statusElement.textContent='';
    return true;
  }catch(error){
    if(statusElement)statusElement.textContent=`Unavailable: ${error.message}`;
    else resultElement.textContent=`Unavailable: ${error.message}`;
    return false;
  }
}
async function checkAllWalletApiBalances(){
  const wallets=[...db.wallets],button=document.getElementById('refreshAllWalletBalances'),status=document.getElementById('overview-wallet-bulk-status');
  if(!wallets.length)return;
  const requiresKey=wallets.some(wallet=>wallet.network!=='bitcoin'&&wallet.network!=='solana');
  let key='';
  if(requiresKey)key=prompt('Enter a newly rotated Etherscan API key to check all EVM wallets. The previously shared key should be revoked; this key is used for this batch only and is not saved:')||'';
  if(button)button.disabled=true;
  if(status)status.textContent=`Checking ${wallets.length} wallet profile${wallets.length===1?'':'s'}…`;
  let updated=0,failed=0,skipped=0;
  try{
    for(const wallet of wallets){
      const needsKey=wallet.network!=='bitcoin'&&wallet.network!=='solana';
      if(needsKey&&!key){
        const statusElement=document.getElementById(`overview-wallet-status-${Number(wallet.id)}`);
        if(statusElement)statusElement.textContent='Skipped: no Etherscan key entered.';
        skipped++;
      }else if(await checkWalletApiBalance(wallet.id,key))updated++;
      else failed++;
    }
  }finally{
    if(button)button.disabled=false;
    if(status)status.textContent=`Updated ${updated} of ${wallets.length} wallet balances.${failed?` ${failed} check${failed===1?'':'s'} failed.`:''}${skipped?` ${skipped} EVM check${skipped===1?'':'s'} skipped because no key was entered.`:''}`;
  }
}
function refreshWalletSoftwareBalance(id){
  const wallet=db.wallets.find(item=>Number(item.id)===Number(id));
  if(!wallet)return;
  const result=walletSoftwareBalance(wallet),element=document.getElementById(`wallet-software-${Number(id)}`);
  if(element)element.textContent=`${quantity(result.qty)} ${wallet.token}${result.count?'': ' · no matching activity'}`;
}
function deleteWalletProfileData(id,deleteTransactions){
  const wallet=db.wallets.find(item=>Number(item.id)===Number(id));
  if(!wallet)return;
  if(deleteTransactions){
    const transactions=walletProfileTransactions(wallet);
    const transactionIds=new Set(transactions.map(tx=>Number(tx.id)));
    for(const tx of transactions)reverseJournalEntries(tx,'Wallet and its transactions deleted');
    db.transactions=db.transactions.filter(tx=>!transactionIds.has(Number(tx.id)));
  }
  db.wallets=db.wallets.filter(item=>Number(item.id)!==Number(id));
  save();render();
}
function removeWalletProfile(id){
  const wallet=db.wallets.find(item=>Number(item.id)===Number(id));
  if(!wallet)return;
  const transactionCount=walletProfileTransactions(wallet).length;
  document.querySelector('#walletDeleteDialog')?.remove();
  document.body.insertAdjacentHTML('beforeend',`<dialog id="walletDeleteDialog" aria-labelledby="walletDeleteTitle"><h2 id="walletDeleteTitle">Delete wallet?</h2><p>Choose whether to keep or delete the ${transactionCount} transaction${transactionCount===1?'':'s'} associated with <b>${esc(wallet.name)}</b>.</p><p class="small">Posted ledger entries for deleted transactions will be reversed for audit.</p><div class="actions wallet-delete-actions"><button type="button" class="btn alt" id="cancelWalletDelete">Cancel</button><button type="button" class="btn alt" id="deleteWalletOnly">Delete wallet only</button><button type="button" class="btn warn" id="deleteWalletAndTransactions">Delete wallet and transactions</button></div></dialog>`);
  const dialog=document.getElementById('walletDeleteDialog');
  dialog.addEventListener('close',()=>dialog.remove());
  document.getElementById('cancelWalletDelete').onclick=()=>dialog.close();
  document.getElementById('deleteWalletOnly').onclick=()=>{dialog.close();deleteWalletProfileData(id,false)};
  document.getElementById('deleteWalletAndTransactions').onclick=()=>{dialog.close();deleteWalletProfileData(id,true)};
  dialog.showModal();
}
function wallets(){
  const allWalletTransactions=db.transactions.filter(isWalletActivity),walletGroups=walletSourceGroups(allWalletTransactions);
  const choices=walletChoices().filter(choice=>choice.kind!=='none'),chosen=chosenWallet(choices),walletTransactions=transactionsOfWallet(allWalletTransactions,chosen);
  const assets=[...new Set(walletTransactions.map(tx=>String(tx.asset||'').trim().toUpperCase()).filter(Boolean))].sort();
  const types=[...new Set(walletTransactions.map(tx=>String(tx.type||'').trim()).filter(Boolean))].sort();
  const categories=[...new Set(walletTransactions.map(transactionCategory))].sort();
  const sources=[...new Set(walletTransactions.map(tx=>String(tx.source||'')).filter(Boolean))].sort();
  const walletRows=walletGroups.length?walletGroups.map(group=>{
    const hasEtherscanBreakdown=group.normalTxHashes.size+group.normalUnlinked+group.internalTransfers+group.erc20Events>0;
    const breakdown=hasEtherscanBreakdown?`<span class="tag">${group.normalTxHashes.size} normal transactions${group.normalUnlinked?` + ${group.normalUnlinked} unlinked`:''}</span><small class="wallet-record-breakdown">${group.internalTransfers} internal transfers · ${group.erc20Events} ERC-20 events${group.otherEtherscanRecords?` · ${group.otherEtherscanRecords} other Etherscan records`:''} · ${group.count} total records</small>`:`<span class="tag">Activity imported · ${group.count} records</span>`;
    return `<tr><td>${esc(group.label)}</td><td>${group.type}</td><td>${breakdown}</td></tr>`;
  }).join(''):'<tr><td colspan="3" class="empty-state">No wallet or exchange activity has been imported yet.</td></tr>';
  const walletProfileRows=db.wallets.length?db.wallets.map(wallet=>{
    const id=Number(wallet.id),network=walletProfileNetwork(wallet),software=walletSoftwareBalance(wallet),snapshot=walletApiBalanceSnapshot(wallet);
    const apiValue=snapshot?`${quantity(snapshot.balance)} ${wallet.token}`:'Not checked';
    return `<tr><td><b>${esc(wallet.name)}</b><small class="wallet-profile-meta">${esc(wallet.token)} · ${esc(network?.name||wallet.network)}</small></td><td class="wallet-profile-address">${esc(wallet.address)}</td><td id="wallet-software-${id}">${quantity(software.qty)} ${esc(wallet.token)}${software.count?'':' · no matching activity'}</td><td><span id="wallet-api-${id}">${esc(apiValue)}</span><small class="wallet-balance-detail" id="wallet-api-checked-${id}">${snapshot?`Checked ${new Date(snapshot.checkedAt).toLocaleString()}`:'Not checked yet'}</small><small class="wallet-balance-detail" id="wallet-api-status-${id}" aria-live="polite"></small></td><td><div class="table-actions"><button class="btn alt" type="button" onclick="refreshWalletSoftwareBalance(${id})">Check software</button><button class="btn alt" type="button" onclick="checkWalletApiBalance(${id})">Check API</button><button class="btn warn" type="button" onclick="removeWalletProfile(${id})">Delete wallet</button></div></td></tr>`;
  }).join(''):'<tr><td colspan="5" class="empty-state">No saved wallet profiles yet. Add one to compare recorded and live balances.</td></tr>';
  const evmWalletOptions=evmNetworks.map(network=>`<option value="${esc(network.id)}">${esc(network.name)} (${esc(network.nativeAsset)})</option>`).join('');
  shell('Wallets',`<div class="grid stats"><section class="card metric-card"><span class="metric-label">Connected sources</span><strong class="metric">${walletGroups.length}</strong><span class="metric-note">Wallets and exchanges</span></section><section class="card metric-card"><span class="metric-label">Imported activity records</span><strong class="metric">${allWalletTransactions.length}</strong><span class="metric-note">EVM records include internal and ERC-20 events</span></section></div>
  ${walletChooserHtml(choices,chosen,allWalletTransactions.length)}
  <section class="card section"><div class="section-heading"><div><span class="section-eyebrow">WALLET BALANCE CHECK</span><h2>Wallet profiles</h2><p class="small">Compare the software balance from imported activity with a read-only live balance from the selected public network.</p></div></div>
  <form id="walletProfileForm"><div class="formgrid"><div class="field"><label for="profileWalletName">Wallet name</label><input id="profileWalletName" name="name" required maxlength="80" placeholder="e.g. Treasury wallet"></div><div class="field"><label for="profileToken">Token name / ticker (optional)</label><input id="profileToken" name="token" maxlength="40" placeholder="Leave blank to use the network coin"></div><div class="field"><label for="profileNetwork">Network</label><select id="profileNetwork" name="network">${evmWalletOptions}<option value="bitcoin">Bitcoin (BTC)</option><option value="solana">Solana (SOL)</option></select></div><div class="field"><label for="profileAddress">Public wallet address</label><input id="profileAddress" name="address" required autocomplete="off" placeholder="Public address only"></div><div class="field"><label for="profileTokenAddress">Token contract / mint (optional)</label><input id="profileTokenAddress" name="tokenAddress" autocomplete="off" placeholder="Only needed to check a specific token balance"></div><div class="field"><label for="profileDecimals">Token decimals (EVM tokens)</label><input id="profileDecimals" name="decimals" type="number" min="0" max="255" step="1" value="18"></div></div><button class="btn" type="submit">Add wallet</button></form>
  <div class="tablewrap section"><table><thead><tr><th>WALLET / TOKEN</th><th>PUBLIC ADDRESS</th><th>SOFTWARE BALANCE</th><th>API BALANCE</th><th>ACTIONS</th></tr></thead><tbody>${walletProfileRows}</tbody></table></div>
  <div class="notice">Software balance reflects only matching transactions saved in this browser; it can be incomplete if history was not imported. EVM checks use Etherscan and ask for an API key each time; Bitcoin and Solana use public APIs. Keys are not saved. Use public addresses only—never enter a seed phrase or private key.</div></section>
  <section class="card"><div class="section-heading"><div><span class="section-eyebrow">CONNECTED SOURCES</span><h2>Wallet and exchange registry</h2></div></div><div class="tablewrap"><table><thead><tr><th>NETWORK / ACCOUNT</th><th>TYPE</th><th>STATUS</th></tr></thead><tbody>${walletRows}</tbody></table></div></section>
  <section class="card section" id="walletActivity"><div class="head"><div><span class="section-eyebrow">WALLET ACTIVITY</span><h2>${chosen?`Transactions of ${esc(chosen.name)}`:'Imported wallet transactions'}</h2><div class="small">${chosen?esc(chosen.detail):'Filter wallet and exchange activity.'}</div></div>${chosen?'<button class="btn alt" type="button" onclick="chooseWalletView(null)">Show all wallets</button>':''}</div>
  <div class="filter-grid"><label>Search<input id="walletSearch" placeholder="Asset, date, hash"></label><label>Asset<select id="walletAsset"><option value="">All assets</option>${assets.map(asset=>`<option value="${esc(asset)}">${esc(asset)}</option>`).join('')}</select></label><label>Type<select id="walletType"><option value="">All types</option>${types.map(type=>`<option value="${esc(type)}">${esc(type)}</option>`).join('')}</select></label><label>Category<select id="walletCategory"><option value="">All categories</option>${categories.map(category=>`<option value="${esc(category)}">${esc(category)}</option>`).join('')}</select></label><label>Source<select id="walletSource"><option value="">All sources</option>${sources.map(source=>`<option value="${esc(source)}">${esc(source.replace(/^(etherscan-|mempool-|solana-|exchange-)/,'').replace(/-/g,' '))}</option>`).join('')}</select></label><label>Review status<select id="walletStatus"><option value="">All statuses</option><option>Needs review</option><option>Reviewed</option></select></label><label>Reconciliation<select id="walletReconciliation"><option value="">All</option><option value="yes">Reconciled</option><option value="no">Not reconciled</option></select></label><label>From date<input id="walletFrom" type="date"></label><label>To date<input id="walletTo" type="date"></label></div>
  <p id="walletActivitySummary" class="small" aria-live="polite"></p><div id="walletActivityTable"></div></section>`);
  document.getElementById('walletProfileForm').onsubmit=e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget),network=String(form.get('network')||'');
    const address=String(form.get('address')||'').trim(),tokenAddress=String(form.get('tokenAddress')||'').trim();
    const networkInfo=walletProfileNetwork({network});
    const enteredToken=String(form.get('token')||'').trim().toUpperCase();
    const token=enteredToken||(tokenAddress?'TOKEN':networkInfo?.nativeAsset||'');
    const decimals=Number(form.get('decimals'));
    if(!networkInfo){alert('Choose a supported network.');return}
    if(network==='bitcoin'&&(token!=='BTC'||tokenAddress)){alert('Bitcoin wallet profiles support BTC only; leave the token contract blank.');return}
    if(network==='solana'&&!tokenAddress&&token!=='SOL'){alert('For a non-SOL token, enter its Solana mint address.');return}
    if(evmNetworks.some(item=>item.id===network)){
      if(!/^0x[a-fA-F0-9]{40}$/.test(address)){alert('Enter a valid public EVM address.');return}
      if(tokenAddress&&!/^0x[a-fA-F0-9]{40}$/.test(tokenAddress)){alert('Enter a valid ERC-20 contract address.');return}
      if(tokenAddress&&(!Number.isInteger(decimals)||decimals<0||decimals>255)){alert('Token decimals must be between 0 and 255.');return}
    }else if(network==='solana'&&(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)||tokenAddress&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(tokenAddress))){
      alert('Enter a valid public Solana address and mint, if applicable.');return
    }else if(network==='bitcoin'&&!/^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(address)){
      alert('Enter a valid public Bitcoin mainnet address.');return
    }
    const id=Math.max(0,...db.wallets.map(wallet=>Number(wallet.id)||0))+1;
    db.wallets.push({id,name:String(form.get('name')||'').trim(),token,network,address,tokenAddress,decimals});
    save();render();
  };
  const updateWalletActivity=()=>{
    const query=document.getElementById('walletSearch').value.trim().toLowerCase();
    const asset=document.getElementById('walletAsset').value;
    const type=document.getElementById('walletType').value;
    const category=document.getElementById('walletCategory').value;
    const source=document.getElementById('walletSource').value;
    const status=document.getElementById('walletStatus').value;
    const reconciliation=document.getElementById('walletReconciliation').value;
    const from=document.getElementById('walletFrom').value;
    const to=document.getElementById('walletTo').value;
    const filtered=walletTransactions.filter(tx=>{
      const haystack=[tx.asset,tx.type,transactionCategory(tx),tx.date,tx.txHash,tx.from,tx.to,tx.source].join(' ').toLowerCase();
      return (!query||haystack.includes(query))&&
        (!asset||String(tx.asset||'').toUpperCase()===asset)&&
        (!type||tx.type===type)&&
        (!category||transactionCategory(tx)===category)&&
        (!source||tx.source===source)&&
        (!status||tx.status===status)&&
        (!reconciliation||(reconciliation==='yes'?tx.reconciled===true:tx.reconciled!==true))&&
        (!from||String(tx.date||'')>=from)&&
        (!to||String(tx.date||'')<=to);
    }).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    document.getElementById('walletActivityTable').innerHTML=table(filtered);
    document.getElementById('walletActivitySummary').textContent=`Showing ${filtered.length} of ${walletTransactions.length} ${chosen?`transactions of ${chosen.name}`:'imported wallet and exchange transactions'}.`;
  };
  ['walletSearch','walletAsset','walletType','walletCategory','walletSource','walletStatus','walletReconciliation','walletFrom','walletTo'].forEach(id=>{
    document.getElementById(id).addEventListener('input',updateWalletActivity);
    document.getElementById(id).addEventListener('change',updateWalletActivity);
  });
  updateWalletActivity();
}
function importExport(){
  shell('Import / Export',`<section class="card import-intro"><span class="section-eyebrow">IMPORT & EXPORT</span><h2>Bring your activity in, or back it up</h2><p class="small">Import a wallet CSV from a block explorer or an exchange CSV, or back up and restore your workspace. To pull a wallet&#39;s history straight from the blockchain with an API key, use Wallet Sync.</p></section>
  <details class="card import-flow" open><summary><span class="import-step">1</span><span class="import-summary-copy"><strong>Import from a CSV file</strong><small>A wallet export from a block explorer, or an exchange export</small></span></summary><div class="import-flow-body">
    <details class="import-subflow" open><summary><strong>Wallet CSV from a block explorer</strong><small>Etherscan, BscScan, Basescan, Arbiscan, Polygonscan or Snowscan</small></summary><div class="import-subflow-body explorer-csv">
      <ol class="explorer-csv-steps small"><li>Open your wallet address on the block explorer, for example <b>etherscan.io/address/0x…</b></li><li>On each tab you use: <b>Transactions</b>, <b>Internal Transactions</b>, <b>Token Transfers (ERC-20)</b> and <b>NFT Transfers</b>, click <b>Download Page Data</b> or <b>CSV Export</b> at the bottom, pick the full date range and download.</li><li>Choose the downloaded files below, all at once or one after another: each file you pick is added to the list. Each file's type, the wallet address and the network are detected for you.</li></ol>
      <div class="field"><label for="explorerCsv">CSV files from the explorer</label><input id="explorerCsv" type="file" accept=".csv,text/csv" multiple onchange="previewExplorerCsv()"></div>
      <ul id="explorerCsvFiles" class="explorer-csv-files">${explorerCsvState.files.map(explorerCsvFileRow).join('')}</ul>
      <div id="csvWalletPick" class="csv-wallet-pick">${csvWalletPickHtml()}</div>
      <button class="btn" onclick="importExplorerCsv()">Import wallet CSV</button>
      <div id="explorerCsvStatus" class="sync-message ${explorerCsvState.tone||''}" aria-live="polite">${explorerCsvState.message||''}</div><p id="explorerCsvPriceStatus" class="small" aria-live="polite"></p>
      <p class="small">Records are booked exactly like Wallet Sync: gas fees, failed transactions as fee only, and address-poisoning transfers left out. Files you import twice, or wallets you also sync, are not double counted.</p>
    </div></details>
    <details class="import-subflow"><summary><strong>Exchange CSV</strong><small>Coinbase, Binance, Kraken or another format</small></summary><div class="import-subflow-body"><p class="small">Choose the exchange that created your file.</p><div class="formgrid"><div class="field"><label for="exchangeProvider">Exchange</label><select id="exchangeProvider"><option value="coinbase">Coinbase</option><option value="binance">Binance</option><option value="kraken">Kraken</option><option value="csv">Other / generic CSV</option></select></div><div class="field"><label for="exchangeCsv">CSV file</label><input id="exchangeCsv" type="file" accept=".csv,text/csv"></div></div><button class="btn" onclick="importExchangeCSV()">Import CSV</button><p id="exchangeImportStatus" class="small" aria-live="polite"></p></div></details>
    <p class="small import-help">New records are added for review. Missing prices are fetched automatically when Binance has a matching market pair.</p>
  </div></details>
  <section class="card import-flow import-sync-link"><div class="import-flow-summary-static"><span class="import-step">2</span><span class="import-summary-copy"><strong>Sync a wallet from the blockchain</strong><small>Paste an address and pull its full history, compare balances, fix differences and remove fake tokens</small></span></div><a class="btn" href="sync.html">Open Wallet Sync →</a></section>
  <section class="card section"><h2>Export or restore data</h2><p class="small">Download a transaction CSV, save a full workspace backup, or restore from a backup file.</p><div class="import-export-actions"><div><strong>Transactions</strong><span class="small">Export transaction rows as CSV.</span><button class="btn alt" onclick="csv()">Export transactions CSV</button></div><div><strong>Full workspace</strong><span class="small">Includes transactions, wallets, accounts and settings.</span><div class="row"><button class="btn alt" onclick="backup()">Download backup</button><label class="btn alt import-restore">Choose backup<input id="restore" type="file" accept=".json" hidden></label></div><p class="small" id="restoreStatus" aria-live="polite">A validation preview appears before any restore is applied.</p></div></div></section><section class="card section"><h2>Data integrity</h2><p class="small">Check for duplicate transaction identifiers, repeated import keys, missing journal references, and unbalanced entries. The check is read-only.</p><button class="btn alt" type="button" onclick="checkWorkspaceIntegrity()">Check workspace integrity</button></section>`);
  [document.querySelectorAll('.import-flow'),document.querySelectorAll('.import-subflow')].forEach(group=>{
    const panels=[...group];
    panels.forEach(panel=>panel.addEventListener('toggle',()=>{
      if(panel.open)panels.filter(other=>other!==panel).forEach(other=>other.open=false);
    }));
  });
  document.getElementById('restore').onchange=restoreBackup;
}
function pricing(){
  const missing=db.transactions.filter(tx=>!(Number(tx.price)>0));
  const priced=db.transactions.filter(tx=>Number(tx.price)>0);
  const holdings=dashboardHoldings();
  const rows=missing.length?[...missing].sort((a,b)=>String(b.date).localeCompare(String(a.date))).map(tx=>`<tr><td>${esc(tx.date)}</td><td><b>${esc(tx.asset)}</b></td><td>${esc(tx.type)}</td><td>${quantity(tx.qty)} ${esc(tx.asset)}</td><td><span class="tag pending">Needs price</span></td><td><button class="btn alt" onclick="editTransaction(${Number(tx.id)})">Review</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty-state">All transactions have recorded positive prices.</td></tr>';
  const liveRows=holdings.length?holdings.map(item=>{
    const record=marketPriceFor(item.asset),value=record?money(record.price*item.qty):'Not fetched';
    const updated=record?.lastUpdatedAt?new Date(record.lastUpdatedAt).toLocaleString():'—';
    return `<tr><td><b>${esc(item.asset)}</b></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${record?money(record.price):'—'}</td><td>${value}</td><td>${esc(record?.symbol||'—')}</td><td>${updated}</td></tr>`;
  }).join(''):'<tr><td colspan="6" class="empty-state">No estimated holdings to value yet.</td></tr>';
  const mappings=db.settings.binanceSymbols||{};
  const mappingText=Object.entries(mappings).map(([ticker,symbol])=>`${ticker}=${symbol}`).join('\n');
  shell('Pricing',`<div class="grid stats pricing-stats"><section class="card metric-card"><span class="metric-label">Priced transactions</span><strong class="metric">${priced.length}</strong><span class="metric-note">${db.settings.currency} reporting currency</span></section><section class="card metric-card"><span class="metric-label">Missing prices</span><strong class="metric">${missing.length}</strong><span class="metric-note">Require manual or historical review</span></section></div>
  <section class="card"><div class="head"><div><span class="section-eyebrow">MARKET VALUATION</span><h2>Live Binance prices</h2><p class="small">Refreshes current prices for estimated net holdings in ${esc(db.settings.currency)}.</p></div><button class="btn" onclick="fetchLivePrices()">Refresh live prices</button></div><p id="livePriceStatus" class="small" aria-live="polite"></p><div class="tablewrap"><table><thead><tr><th>ASSET</th><th>EST. QUANTITY</th><th>UNIT PRICE</th><th>EST. VALUE</th><th>BINANCE PAIR</th><th>UPDATED</th></tr></thead><tbody>${liveRows}</tbody></table></div><div class="notice">Binance public market-data endpoints do not require an API key. USD prices use USDT/USDC spot pairs (stablecoin-to-USD treated as 1); other reporting currencies use a direct pair or a USDT conversion pair when available. Live values are snapshots and may be unavailable for unsupported assets or pairs.</div></section>
  <section class="card section"><div class="section-heading"><div><span class="section-eyebrow">ASSET IDENTIFIERS</span><h2>Binance symbol mappings</h2><p class="small">Ticker symbols can be ambiguous. Map a transaction asset to its Binance base-asset symbol; Solana mint IDs can also be mapped once identified.</p></div></div><form id="binanceSymbolForm"><div class="field"><label for="binanceSymbols">One mapping per line: exact transaction ticker=BINANCE_SYMBOL</label><textarea id="binanceSymbols" rows="6" spellcheck="false">${esc(mappingText)}</textarea></div><button class="btn alt" type="submit">Save Binance mappings</button><span id="binanceSymbolStatus" class="small" aria-live="polite"></span></form><p class="small">Only map a token after confirming its contract matches the Binance-listed asset. Example: <code>SPL:mint-address=TOKEN</code>. Mappings are stored in this browser.</p></section>
  <section class="card section"><div class="head"><div><h2>Unpriced transactions</h2><div class="small">Fetch Binance historical daily close prices or enter reviewed prices in Transactions.</div></div><button class="btn alt" onclick="fetchMissingPrices()">Fetch missing historical prices</button></div><p id="priceStatus" class="small" aria-live="polite"></p><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ASSET</th><th>TYPE</th><th>QUANTITY</th><th>STATUS</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><div class="notice">Historical transaction prices use Binance daily candle closes (UTC). For fiat reporting currencies other than USD, the app uses a direct quote pair or converts through available USDT spot pairs. Missing pairs and out-of-history dates are reported; verify fetched values before accounting or tax use.</div></section>`);
  document.getElementById('binanceSymbolForm').onsubmit=e=>{e.preventDefault();saveBinanceSymbols()};
}
function assets(){
  const holdings=dashboardHoldings();
  const rows=holdings.length?holdings.map(item=>{const price=marketPriceFor(item.asset);return `<tr><td><b>${esc(item.asset)}</b></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${esc(item.sources.join(', ')||'Manual / imported')}</td><td>${price?money(price.price*item.qty):'—'}</td><td><span class="tag">${item.activity} activity records</span></td></tr>`}).join(''):'<tr><td colspan="5" class="empty-state">No estimated balances from the current transaction history.</td></tr>';
  shell('Assets',`<section class="card"><div class="section-heading"><div><span class="section-eyebrow">PORTFOLIO ASSETS</span><h2>Holdings overview</h2><p class="small">Net units estimated from recorded inflows and outflows.</p></div><a class="subtle-link" href="pricing.html">Manage prices →</a></div><div class="tablewrap"><table><thead><tr><th>ASSET</th><th>EST. QUANTITY</th><th>SOURCE</th><th>CURRENT VALUE (${esc(db.settings.currency)})</th><th>ACTIVITY</th></tr></thead><tbody>${rows}</tbody></table></div><p class="chart-footnote">Current values use the last fetched Binance price. Transfers and unpriced history can make balances incomplete.</p></section>`);
}
function categories(){
  const descriptions={
    Trading:'Buys and sells',
    'Wallet movement':'Deposits, withdrawals, and transfers',
    Income:'Rewards and income activity',
    'Operating expense':'Fees and transaction costs',
    Other:'Other recorded activity'
  };
  const rows=transactionCategories.map(category=>{
    const matching=db.transactions.filter(tx=>transactionCategory(tx)===category);
    const reviewed=matching.filter(tx=>tx.status==='Reviewed').length;
    const reconciled=matching.filter(tx=>tx.reconciled===true).length;
    const pricedValue=matching.reduce((sum,tx)=>sum+(transactionPrice(tx)||0),0);
    const unpriced=matching.filter(tx=>transactionPrice(tx)===null).length;
    return `<tr><td><b>${esc(category)}</b></td><td>${esc(descriptions[category])}</td><td>${matching.length}</td><td>${reviewed} / ${matching.length}</td><td>${reconciled} / ${matching.length}</td><td>${unpriced}</td><td>${money(pricedValue)}</td></tr>`;
  });
  const needsReview=db.transactions.filter(tx=>tx.status!=='Reviewed').length;
  const notReconciled=db.transactions.filter(tx=>tx.reconciled!==true).length;
  const activeCategories=transactionCategories.filter(category=>db.transactions.some(tx=>transactionCategory(tx)===category)).length;
  shell('Categories',`<div class="grid stats"><section class="card metric-card"><span class="metric-label">Categories in use</span><strong class="metric">${activeCategories}</strong><span class="metric-note">Of ${transactionCategories.length} available</span></section><section class="card metric-card"><span class="metric-label">Not reconciled</span><strong class="metric">${notReconciled}</strong><span class="metric-note">Transactions requiring reconciliation</span></section><section class="card metric-card"><span class="metric-label">Needs review</span><strong class="metric">${needsReview}</strong><span class="metric-note">Transactions not yet reviewed</span></section></div>
  <section class="card"><div class="section-heading"><div><span class="section-eyebrow">ACTIVITY CLASSIFICATION</span><h2>Transaction categories</h2><p class="small">Categories can be assigned from the Transactions register. This view summarizes classifications, not asset balances.</p></div></div><div class="tablewrap"><table><thead><tr><th>CATEGORY</th><th>INCLUDES</th><th>RECORDS</th><th>REVIEWED</th><th>RECONCILED</th><th>UNPRICED</th><th>PRICED VALUE (${esc(db.settings.currency)})</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></section>
  <div class="notice">Categories are descriptive classifications and do not determine tax treatment. Confirm classifications and reconciliation against your records.</div>`);
}
function render(){
  ({transactions,accounts,reports,journal,tax,settings,wallets,pricing,assets,categories,'import-export':importExport,sync:walletSync}[page]||dashboard)();
  if(page==='index'&&location.hash){document.getElementById(location.hash.slice(1))?.scrollIntoView()}
}
ensureAccountingSchema();
render();
