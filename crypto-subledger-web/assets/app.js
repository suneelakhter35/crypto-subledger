
const seed={transactions:[],
accounts:[['1000','Cash and fiat','Asset'],['1100','Crypto assets','Asset'],['1200','Exchange receivable','Asset'],['2000','Exchange payable','Liability'],['3000','Owner equity','Equity'],['4000','Realized gains','Income'],['5000','Trading fees','Expense']],
settings:{org:'My Crypto Business',currency:'USD',method:'FIFO',country:'US'}};
// A workspace from its saved text; a new one when nothing was saved.
function readWorkspace(json){
  const workspace=JSON.parse(json||'null')||JSON.parse(JSON.stringify(seed));
  for(const name of ['journalEntries','wallets','walletSyncs','hiddenTokens','trustedTokens'])if(!Array.isArray(workspace[name]))workspace[name]=[];
  if(!workspace.settings.country||workspace.settings.country==='Not configured')workspace.settings.country='US';
  return workspace;
}
// Filled from the saved data by startApp() at the end of this file.
let db=readWorkspace(null);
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
    ['5100','Realized losses','Expense'],
    ['5200','Payments made in crypto','Expense']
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
  return journalOf(transactionId).find(entry=>entry.status==='Posted'&&!entry.reverses);
}
// The journal entries of one transaction. Entries are only ever added, so the index is extended, not rebuilt.
const journalIndex={list:null,count:0,entries:new Map()};
function journalOf(transactionId){
  const index=journalIndex,list=db.journalEntries;
  if(index.list!==list||index.count>list.length)Object.assign(index,{list,count:0,entries:new Map()});
  for(;index.count<list.length;index.count++){
    const entry=list[index.count],id=Number(entry.transactionId);
    if(index.entries.has(id))index.entries.get(id).push(entry);else index.entries.set(id,[entry]);
  }
  return index.entries.get(Number(transactionId))||[];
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
  const id=`J-${newRecordId()}`;
  const entry={id,transactionId:tx.id,date:tx.date,currency:db.settings.currency,memo,status:'Posted',createdAt:new Date().toISOString(),lines,isReversal,reverses};
  db.journalEntries.push(entry);
  tx.journalEntryId=id;
  tx.accountingStatus=isReversal?'Not posted':`Posted · ${id}`;
  return entry;
}
function reverseJournalEntries(tx,reason){
  const active=journalOf(tx.id).filter(entry=>entry.status==='Posted'&&!entry.reverses);
  for(const entry of active){
    entry.status='Reversed';entry.reversedAt=new Date().toISOString();entry.reversalReason=reason;
    const lines=entry.lines.map(line=>journalLine(line.accountCode,line.credit,line.debit,line.asset,line.quantity));
    const reversal=saveJournalEntry(tx,lines,`Reversal of ${entry.id}: ${reason}`,true,entry.id);
    if(reversal)reversal.transactionId=entry.transactionId;
  }
  return active.length>0;
}
// A movement between wallets stays pending itself, but the gas paid for it is booked. Such an entry does not make the transaction posted.
function isPosted(tx){const entry=activeJournalEntry(tx.id);return Boolean(entry)&&!entry.gasOnly}
// A posting that depends on what earlier coins cost.
function usesCoinCost(tx){return tx.type==='Sell'||tx.type==='Fee'||TxFlows.separateFee(tx)>0}
// Gas is an expense at its value that day. The coins leave at what they cost; the difference is a realized gain or loss.
function gasLines(item,value,gain){
  const cost=moneyRound(value-gain),lines=[];
  if(value>0)lines.push(journalLine('5000',value,0));
  if(gain<0)lines.push(journalLine('5100',-gain,0));
  if(cost>0)lines.push(journalLine('1100',0,cost,item.asset,item.qty));
  if(gain>0)lines.push(journalLine('4000',0,gain));
  return lines;
}
function postTransaction(tx,taxResults=null){
  const active=activeJournalEntry(tx.id);
  const movement=transactionPrice(tx)===null?'Pending: missing reporting-currency price':'Pending: movement needs wallet/account mapping';
  if(active){tx.accountingStatus=active.gasOnly?`Gas posted · ${active.id}. ${movement}`:`Posted · ${active.id}`;return !active.gasOnly}
  if(TxFlows.isFake(tx)){tx.accountingStatus='Not posted: fake token';return false}
  const tax=()=>taxResults||=calculateTaxResults(db.transactions,db.settings.method);
  const coinFee=usesCoinCost(tx)?tax().fees.get(tx):null;
  if(!['Buy','Sell','Reward','Fee'].includes(tx.type)){
    tx.accountingStatus=movement;
    if(coinFee?.complete&&(coinFee.booked.value||coinFee.booked.gain)){
      const entry=saveJournalEntry(tx,gasLines(coinFee,coinFee.booked.value,coinFee.booked.gain),`Network fee · ${coinFee.asset}`);
      if(entry){entry.gasOnly=true;tx.accountingStatus=`Gas posted · ${entry.id}. ${movement}`}
    }
    return false;
  }
  const amount=transactionPrice(tx);
  if(amount===null){tx.accountingStatus='Pending: missing reporting-currency price';return false}
  const gross=moneyRound(amount);
  let lines=[];
  if(tx.type==='Fee'){
    if(!tx.feeAsset&&Number(tx.fee)>0){tx.accountingStatus='Pending: fee transaction needs review';return false}
    if(!coinFee?.complete){tx.accountingStatus='Pending: cost of these coins is not known';return false}
    lines=gasLines(coinFee,coinFee.booked.value,coinFee.booked.gain);
    if(!lines.length){tx.accountingStatus='Not posted: under one cent, added to the next fee';return false}
    return Boolean(saveJournalEntry(tx,lines,`${tx.type} · ${tx.asset}`));
  }
  if(!Number.isFinite(gross)||gross<=0){tx.accountingStatus='Pending: missing reporting-currency price';return false}
  const fee=coinFee?0:transactionFee(tx);
  if(fee===null){tx.accountingStatus='Pending: fee needs valuation';return false}
  const valuedFee=moneyRound(fee);
  if(!Number.isFinite(valuedFee)||valuedFee<0){tx.accountingStatus='Pending: invalid fee';return false}
  if(coinFee?.unknownQty>1e-10){tx.accountingStatus='Pending: cost of the coins paid as gas is not known';return false}
  // Gas paid in coins: what those coins cost leaves the crypto account.
  const gasCost=coinFee?moneyRound(coinFee.costBasis):0,gasOut=gasCost>0?[journalLine('1100',0,gasCost,coinFee.asset,coinFee.qty)]:[];
  if(tx.type==='Buy'){
    lines=[journalLine('1100',gross+valuedFee+gasCost,0,tx.asset,Number(tx.qty)||0),journalLine('1000',0,gross+valuedFee),...gasOut];
  }else if(tx.type==='Sell'){
    const results=tax();
    results.byId||=new Map(results.sales.map(item=>[Number(item.tx.id),item]));
    const sale=results.byId.get(Number(tx.id));
    if(!sale||!sale.complete){tx.accountingStatus=sale?.unknownQty>1e-10?'Pending: cost basis incomplete':'Pending: sale needs price or fee review';return false}
    const saleGross=moneyRound(sale.grossProceeds),saleFee=valuedFee,basis=moneyRound(sale.costBasis),gasValue=coinFee?moneyRound(coinFee.value??coinFee.costBasis):0;
    if(!Number.isFinite(saleGross)||!Number.isFinite(basis)||saleGross<saleFee||basis<0){tx.accountingStatus='Pending: invalid sale values';return false}
    lines=[journalLine(TxFlows.labelOf(tx)?.id==='payment'?'5200':'1000',saleGross-saleFee,0),journalLine('1100',0,basis,tx.asset,Number(tx.qty)||0),...gasOut];
    if(saleFee+gasValue>0)lines.push(journalLine('5000',saleFee+gasValue,0));
    const gain=moneyRound(saleGross-basis+gasValue-gasCost);
    if(gain>0)lines.push(journalLine('4000',0,gain));
    else if(gain<0)lines.push(journalLine('5100',Math.abs(gain),0));
  }else{
    if(valuedFee>0){tx.accountingStatus='Pending: reward fee needs review';return false}
    lines=[journalLine('1100',gross+gasCost,0,tx.asset,Number(tx.qty)||0),journalLine('4100',0,gross),...gasOut];
  }
  return Boolean(saveJournalEntry(tx,lines,`${tx.type} · ${tx.asset}`));
}
function postPendingTransactions(transactions){
  refreshFakes();
  const tax=transactions.some(usesCoinCost)?calculateTaxResults(db.transactions,db.settings.method):null;
  for(const tx of transactions)postTransaction(tx,tax);
}
function rebuildPostedSales(){
  const posted=db.transactions.filter(tx=>usesCoinCost(tx)&&activeJournalEntry(tx.id));
  for(const tx of posted)reverseJournalEntries(tx,'Cost-basis method changed');
  postPendingTransactions(posted);
}
function transactionCurrency(tx){
  if(tx.priceCurrency)return tx.priceCurrency;
  const source=String(tx.priceSource||'').match(/\((USD|EUR|GBP|AUD|CAD|PKR)\)/);
  return source?source[1]:'USD';
}
const priceTickerOf=id=>WalletSync.priceTicker(id,db.settings.binanceSymbols);
// A price fetched by symbol before tokens were told apart by contract: it belongs to another coin.
function borrowedPrice(tx){return Boolean(tx.tokenContract)&&/^Binance/.test(String(tx.priceSource||''))&&!priceTickerOf(WalletSync.assetId(tx))}
function transactionPrice(tx){
  if(borrowedPrice(tx))return null;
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
function cryptoFeeAsset(tx){
  return String(tx.feeAsset||(String(tx.source||'').startsWith('etherscan')?'ETH':'')).toUpperCase();
}
// The fee in the reporting currency, also when it was paid in a coin whose price that day is known.
function transactionFeeValue(tx){
  const cash=transactionFee(tx),asset=cryptoFeeAsset(tx);
  if(cash!==null||!asset)return cash;
  if(asset===WalletSync.assetId(tx)&&transactionPrice(tx)!==null)return Number(tx.fee)*Number(tx.price);
  if(db.settings.currency==='USD'&&asset==='USDT')return Number(tx.fee);
  const price=Number(db.coinPrices?.[`${asset}|${tx.date}|${db.settings.currency}`]);
  return price>0?Number(tx.fee)*price:null;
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
// sales: every Sell. gas: every fee paid in coins that is not part of a purchase or sale; spending those coins is a disposal too.
// fees: every fee paid in coins, by transaction, with what the coins were worth and what they cost.
function calculateTaxResults(transactions,method){
  if(!costBasisMethods.includes(method))return{supported:false,method,sales:[],gas:[],fees:new Map(),lots:[],totalProceeds:0,totalKnownBasis:0,totalGain:0,gasGain:0,realizedGain:0,gasOpen:0,completeCount:0,missingPriceCount:0,unknownBasisCount:0};
  const inventories=new Map(),sales=[],gas=[],fees=new Map(),pairedDeposits=new Set(),transferOut=new Map();
  const ordered=transactions.filter(tx=>!TxFlows.isFake(tx)).map((tx,index)=>({tx,index})).sort((a,b)=>String(a.tx.date||'').localeCompare(String(b.tx.date||''))||a.index-b.index);
  // Within a day, follow the clock when every record of that day has a time (many files list the newest first).
  for(let start=0;start<ordered.length;){
    let end=start+1;while(end<ordered.length&&ordered[end].tx.date===ordered[start].tx.date)end++;
    const day=ordered.slice(start,end);
    if(day.length>1&&day.every(item=>item.tx.time))ordered.splice(start,day.length,...day.sort((a,b)=>Date.parse(a.tx.time)-Date.parse(b.tx.time)||a.index-b.index));
    start=end;
  }
  ordered.forEach((item,index)=>{item.index=index});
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
    const id=WalletSync.assetId(tx),asset=WalletSync.transferName(id),event=tx.logIndex??tx.traceId??'';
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
  // Removes a quantity from the lots with the chosen method and returns what it cost.
  const takeLots=(lots,quantity)=>{
    lots.sort((a,b)=>a.sequence-b.sequence);
    let remaining=quantity,costBasis=0,unknownQty=0;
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
    return{costBasis,unknownQty,matches};
  };
  // A fee paid in coins uses those coins up, so it costs what they cost. Coins without a known cost count at their price that day.
  const chargeFee=(tx,separate=false)=>{
    const quantity=TxFlows.separateFee(tx),fee=transactionFeeValue(tx);
    if(quantity<=tolerance)return fee;
    const asset=String(tx.feeAsset).trim().toUpperCase(),used=takeLots(lotsFor(asset,accountKey(tx)),quantity);
    coinFee(tx,asset,quantity,fee,used,separate);
    return used.unknownQty<=tolerance?used.costBasis:fee===null?null:used.costBasis+fee*used.unknownQty/quantity;
  };
  const coinFee=(tx,asset,qty,value,used,separate)=>{
    const complete=value!==null&&used.unknownQty<=tolerance;
    const item={tx,asset:WalletSync.assetLabel(asset),assetId:asset,qty,value,costBasis:used.costBasis,unknownQty:used.unknownQty,matches:used.matches,complete,gain:complete?value-used.costBasis:null};
    fees.set(tx,item);if(separate)gas.push(item);
  };
  let eventOrder=0;
  for(const {tx} of ordered){
    const currentOrder=eventOrder++;
    const asset=WalletSync.assetId(tx);
    const qty=Number(tx.qty);
    if(!asset||!Number.isFinite(qty)||qty<=0)continue;
    if(['Buy','Reward','Deposit'].includes(tx.type)){
      if(pairedDeposits.has(tx))continue;
      const basis=tx.type==='Deposit'?null:transactionPrice(tx);
      const lot={qty,basis,unitBasis:basis===null?null:basis/qty,date:tx.date,type:tx.type,sequence:currentOrder,tx};
      lotsFor(asset,accountKey(tx),true).push(lot);
      const fee=chargeFee(tx,tx.type==='Deposit');
      if(basis!==null&&lot.qty>tolerance){lot.basis=fee===null?null:lot.basis+fee;lot.unitBasis=fee===null?null:lot.basis/lot.qty}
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
      if(move>tolerance)destination.push({qty:move,basis:null,unitBasis:null,date:tx.date,type:'Transfer (basis unknown)',sequence:currentOrder,tx});
      chargeFee(tx,true);
      continue;
    }
    // The gas itself is an expense, not a loss. Only the change in price since the coins were bought is a gain or loss.
    if(tx.type==='Fee'){
      const value=transactionPrice(tx),cash=asset===db.settings.currency&&value!==null;
      coinFee(tx,asset,qty,value,cash?{costBasis:value,unknownQty:0,matches:[]}:takeLots(lotsFor(asset,accountKey(tx)),qty),true);
      continue;
    }
    if(tx.type!=='Sell'){chargeFee(tx,true);continue}
    const{costBasis,unknownQty,matches}=takeLots(lotsFor(asset,accountKey(tx)),qty);
    const grossProceeds=transactionPrice(tx);
    const fee=chargeFee(tx);
    const netProceeds=grossProceeds===null||fee===null?null:grossProceeds-fee;
    const complete=netProceeds!==null&&unknownQty<=tolerance;
    sales.push({tx,asset:WalletSync.assetLabel(asset),qty,grossProceeds,fee,netProceeds,costBasis,unknownQty,complete,gain:complete?netProceeds-costBasis:null,matches});
  }
  // Most gas fees are a few cents or less. What rounding leaves over goes to the next fee, so the ledger total is right to the cent.
  let overValue=0,overGain=0;
  for(const item of gas){
    if(!item.complete)continue;
    const value=Math.max(0,moneyRound(item.value+overValue)),gain=Math.min(value,moneyRound(item.gain+overGain));
    overValue+=item.value-value;overGain+=item.gain-gain;
    item.booked={value,gain};
  }
  const gasGain=gas.reduce((sum,item)=>sum+(item.gain??0),0),totalGain=sales.reduce((sum,sale)=>sum+(sale.gain??0),0);
  // What is left: every lot still held, with its cost (null when unknown).
  const lots=[...inventories].flatMap(([asset,accounts])=>[...accounts].flatMap(([account,list])=>list.filter(lot=>lot.qty>tolerance).map(lot=>({...lot,asset,account}))));
  const knownProceeds=sales.reduce((sum,sale)=>sum+(sale.grossProceeds??0),0);
  const totalKnownBasis=sales.reduce((sum,sale)=>sum+sale.costBasis,0);
  return{
    supported:true,method,sales,gas,fees,lots,totalProceeds:knownProceeds,totalKnownBasis,
    totalGain,gasGain,realizedGain:totalGain+gasGain,gasOpen:gas.filter(item=>!item.complete).length,
    completeCount:sales.filter(sale=>sale.complete).length,
    missingPriceCount:sales.filter(sale=>sale.grossProceeds===null).length,
    unknownBasisCount:sales.filter(sale=>sale.unknownQty>tolerance).length
  };
}
// Works out again which tokens are left out of the totals. Runs before anything is shown, posted or saved.
function refreshFakes(){TokenList.setExtra(db.tokenList);TxFlows.setFakes(WalletSync.likelyFakeRecords(db.transactions,db.trustedTokens||[]))}
function save(){
  refreshFakes();
  WorkspaceStore.save(JSON.stringify(db)).then(()=>document.getElementById('saveError')?.remove(),showSaveError);
}
// For imports: waits until everything is saved, or puts the workspace back as it was and reports the error.
async function saveOrUndo(){
  refreshFakes();
  try{await WorkspaceStore.save(JSON.stringify(db))}
  catch(error){db=readWorkspace(WorkspaceStore.lastSaved());refreshFakes();throw error}
}
function showSaveError(error){
  document.getElementById('saveError')?.remove();
  document.body.insertAdjacentHTML('afterbegin',`<div id="saveError" class="save-error" role="alert"><b>Your last change was not saved.</b> ${esc(error?.message||error)}${error?.otherTab?'':' Free some disk space, or download a backup from Import / Export before closing this page.'}</div>`);
}
const storageLimitText=error=>error?.otherTab?error.message:WorkspaceStore.large()?'The browser could not store it; the disk may be full.':'This browser only offers about 5 MB of storage here, for example in a private window.';
// Leaving a page waits for a running save.
document.addEventListener('click',event=>{
  const link=event.target.closest?.('a[href]');
  if(!link||!WorkspaceStore.busy()||link.target==='_blank'||link.origin!==location.origin||event.ctrlKey||event.metaKey||event.shiftKey||event.button)return;
  event.preventDefault();WorkspaceStore.idle().then(()=>{location.href=link.href});
});
// The Back button can bring back a page as it was, with old data.
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
window.addEventListener('beforeunload',event=>{if(WorkspaceStore.busy())event.preventDefault()});

function setTheme(theme,persist=false){document.documentElement.dataset.theme=theme;if(persist)localStorage.setItem('subledger-theme',theme);const button=document.querySelector('#themeToggle');if(button){button.setAttribute('aria-label',`Switch to ${theme==='dark'?'light':'dark'} mode`);button.setAttribute('aria-pressed',String(theme==='dark'))}}
function toggleTheme(){setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark',true)}
// loading: the page frame before the saved data is read.
function shell(title,content,loading=false){
  document.title='Apna SubLedger | '+title;
  const isOverview=page==='index';
  const theme=document.documentElement.dataset.theme==='dark'?'dark':'light';
  const themeButton=`<button type="button" class="theme-toggle" id="themeToggle" aria-label="Switch to ${theme==='dark'?'light':'dark'} mode" aria-pressed="${theme==='dark'}" onclick="toggleTheme()"><span class="theme-toggle-track" aria-hidden="true"><svg class="theme-icon sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3.5"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"></path></svg><svg class="theme-icon moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20.2 15.4A8.5 8.5 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z"></path></svg><span class="theme-toggle-thumb"></span></span></button>`;
  const side=`<aside class="side"><div class="brand">◈ Apna <span>SubLedger</span></div><nav class="nav" aria-label="Main navigation"><small>WORKSPACE</small>${nav.map(n=>`<a class="${page===n[0]?'active':''}" ${page===n[0]?'aria-current="page"':''} href="${n[2]}">${n[1]}</a>`).join('')}</nav><p class="small side-foot">Private local workspace<br>Data stays in this browser</p></aside>`;
  const main=`<main><header class="top"><div class="top-title"><div class="kicker">${isOverview?'PORTFOLIO OVERVIEW':'CRYPTO ACCOUNTING WORKSPACE'}</div><h1>${title}</h1><div class="muted">${loading?'&nbsp;':esc(db.settings.org)+(isOverview?'':` · ${db.settings.currency}`)}</div></div><div class="top-actions">${themeButton}${isOverview?'<span class="sync-status"><span aria-hidden="true">●</span> Private · Local</span>':'<span class="pill">● Local workspace</span>'}</div></header>${content}<div class="foot">Prototype only · Data stays in this browser · Back up regularly.</div></main>`;
  // The menu is drawn once, so it never moves or flashes when the page is drawn again.
  const current=document.querySelector('.shell > main');
  if(current)current.outerHTML=main;
  else document.querySelector('#app').innerHTML=`<div class="shell">${side}${main}</div>`;
}
// Plays an entrance animation (see "Changing tabs" in style.css) on what is drawn next, once.
function playEntrance(name){
  const root=document.documentElement;
  root.classList.remove(name);void root.offsetWidth;root.classList.add(name);
  clearTimeout(playEntrance[name]);playEntrance[name]=setTimeout(()=>root.classList.remove(name),1000);
}
// Content comes from below when the new tab is further down the menu, and from above when it is further up.
function playTabEntrance(){
  const tab=nav.findIndex(([id])=>id===page),last=sessionStorage.getItem('subledger-last-tab');
  sessionStorage.setItem('subledger-last-tab',tab);
  document.documentElement.style.setProperty('--enter-from',last===null||Number(last)===tab?'10px':tab>Number(last)?'26px':'-26px');
  playEntrance('page-enter');
}
// Long lists show their first rows only: a page with thousands of rows stops responding.
const LIST_LIMIT=200;
function listRows(rows,rowHtml,columns){
  return rows.slice(0,LIST_LIMIT).map(rowHtml).join('')+(rows.length>LIST_LIMIT?`<tr><td colspan="${columns}" class="small">Showing the first ${LIST_LIMIT} of ${rows.length.toLocaleString('en-US')}.</td></tr>`:'');
}
// A transaction table in pages. A changed filter (key) starts again at the first page.
const pageStates={};
function pagedTable(element,rows,{indices=null,...options}={}){pagedRows(element,rows,{...options,draw:shown=>table(shown,true,indices)})}
// draw turns the rows of one page into HTML.
function pagedRows(element,rows,{key='',draw,onDraw=()=>{}}){
  const pages=Math.max(1,Math.ceil(rows.length/LIST_LIMIT)),state=pageStates[element.id]?.key===key?pageStates[element.id]:{key,page:0};
  pageStates[element.id]=state;state.page=Math.min(state.page,pages-1);
  const start=state.page*LIST_LIMIT,button=(label,page,off)=>`<button type="button" class="btn alt" data-page="${page}" ${off?'disabled':''}>${label}</button>`;
  replaceTable(element,draw(rows.slice(start,start+LIST_LIMIT))+(pages>1?`<nav class="table-pages" aria-label="Pages">${button('First',0,!state.page)}${button('Previous',state.page-1,!state.page)}<span class="small" aria-live="polite">Rows ${(start+1).toLocaleString('en-US')} to ${Math.min(start+LIST_LIMIT,rows.length).toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')}</span>${button('Next',state.page+1,state.page===pages-1)}${button('Last',pages-1,state.page===pages-1)}</nav>`:''));
  element.querySelectorAll('[data-page]').forEach(item=>{item.onclick=()=>{
    state.page=Number(item.dataset.page);pagedRows(element,rows,{key,draw,onDraw});
    const wrap=element.querySelector('.tablewrap');if(wrap)wrap.scrollTop=0;element.scrollIntoView({block:'nearest'});
  }});
  onDraw();
}
function table(rows,selectable=false,transactionIndices=null){
  const indices=selectable?(transactionIndices||new Map(db.transactions.map((tx,index)=>[tx,index]))):null;
  const selectionHeading=selectable?'<th class="transaction-select-cell">SELECT</th>':'';
  const columns=selectable?14:13;
  const bodyRows=rows.length?rows.map(t=>{
    const selectionCell=selectable?`<td class="transaction-select-cell"><input type="checkbox" class="transaction-select" data-transaction-index="${indices.get(t)}" aria-label="Select ${esc(t.date)} ${esc(t.asset)} ${esc(t.type)} transaction"></td>`:'';
    return `<tr>${selectionCell}<td>${esc(t.date)}</td><td><b>${esc(WalletSync.assetLabel(WalletSync.assetId(t)))}</b>${t.spam?' <span class="tag pending" title="Confirmed fake token: kept for the record, excluded from holdings, pricing and tax">Fake</span>':TxFlows.isFake(t)?' <span class="tag pending" title="Left out of every total. If it is real, open the wallet, go to step 4 and press Not fake.">Likely fake</span>':''}</td><td>${esc(t.type)}</td><td>${labelCell(t)}</td><td>${esc(transactionCategory(t))}</td><td>${t.qty}</td><td title="${esc(t.priceSource||'')}">${money(t.price)}</td><td class="${flowDirection(t)==='in'?'positive-amount':flowDirection(t)==='out'?'negative-amount':''}">${money(val(t))}</td><td>${esc(feeDisplay(t))}</td><td><span class="tag ${t.status==='Reviewed'?'':'pending'}">${esc(t.status||'Needs review')}</span></td><td><span class="tag ${journalStatus(t).startsWith('Posted')?'':'pending'}">${esc(journalStatus(t))}</span></td><td><button type="button" class="reconcile-toggle ${t.reconciled===true?'reconciled':'unreconciled'}" aria-pressed="${t.reconciled===true}" title="${t.reconciled===true?'Click to mark as not reconciled':'Click to mark as reconciled'}" onclick="toggleReconciliation(${Number(t.id)})"><span aria-hidden="true">●</span> ${t.reconciled===true?'Reconciled':'Not reconciled'}</button></td><td><div class="table-actions"><button class="btn alt" onclick="editTransaction(${Number(t.id)})">Edit</button><button class="btn alt" onclick="categorizeTransaction(${Number(t.id)})">Categorize</button><button class="btn alt" onclick="review(${Number(t.id)})">Review</button><button class="btn warn" onclick="removeTx(${Number(t.id)})">×</button></div></td></tr>`;
  }).join(''):`<tr><td colspan="${columns}">No transactions yet.</td></tr>`;
  return `<div class="tablewrap"><table><thead><tr>${selectionHeading}<th>DATE</th><th>ASSET</th><th>TYPE</th><th>LABEL</th><th>CATEGORY</th><th>QUANTITY</th><th>UNIT PRICE</th><th>VALUE</th><th>FEE</th><th>REVIEW</th><th>ACCOUNTING</th><th>RECONCILIATION</th><th></th></tr></thead><tbody>${bodyRows}</tbody></table></div>`;
}
function add(wallet=null){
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
    <div class="field"><label for="txWallet">Wallet Name</label><input id="txWallet" name="wallet" type="text" autocomplete="off" value="${esc(wallet?.name||'')}" ${wallet?'readonly':''} placeholder="Wallet or exchange name"></div>
  </div><div class="actions"><button type="button" class="btn alt" onclick="modal.close()">Cancel</button> <button class="btn">Save</button></div></form></dialog>`);
  const dialog=document.getElementById('modal');
  dialog.showModal();
  document.getElementById('txform').onsubmit=e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget),type=form.get('type');
    const tx={id:newRecordId(),date:form.get('date'),asset:String(form.get('asset')).trim().toUpperCase(),type,category:defaultCategory(type),qty:Number(form.get('qty')),price:Number(form.get('price')),priceCurrency:db.settings.currency,fee:Number(form.get('fee'))||0,feeCurrency:db.settings.currency,from:String(form.get('from')||'').trim(),to:String(form.get('to')||'').trim(),wallet:String(form.get('wallet')||'').trim(),status:'Needs review',reconciled:false};
    if(wallet)tx.accountId=wallet.accountId;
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
function csv(){let a=[['date','asset','type','category','quantity','unit_price','value','fee','from_address','to_address','wallet_name','status','reconciled','reconciled_at','label'],...db.transactions.map(t=>[t.date,t.asset,t.type,transactionCategory(t),t.qty,t.price,val(t),t.fee,t.from||'',t.to||'',t.wallet||'',t.status,t.reconciled===true,t.reconciledAt||'',TxFlows.labelOf(t)?.name||''])];let link=document.createElement('a');link.href=URL.createObjectURL(new Blob([a.map(r=>r.map(value=>`"${String(value??'').replace(/"/g,'""')}"`).join(',')).join('\r\n')],{type:'text/csv'}));link.download='apna-subledger-transactions.csv';link.click()}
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
  return TxFlows.holdings(db.transactions,walletSourceName).filter(x=>Math.abs(x.qty)>1e-10).sort((a,b)=>Math.abs(b.qty)-Math.abs(a.qty));
}
const walletSourcePrefixes=['etherscan-','mempool-','solana-','exchange-','file-'];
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
    if(TxFlows.isFake(tx)||transactionPrice(tx)===null)continue;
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
  const pricedActivity=filtered.filter(tx=>!TxFlows.isFake(tx)&&transactionPrice(tx)!==null).reduce((sum,tx)=>sum+Math.max(0,val(tx)),0);
  const portfolioHoldings=dashboardHoldings();
  const missingMarketPrices=portfolioHoldings.filter(item=>!marketPriceFor(item.id)).length;
  const marketValue=portfolioHoldings.reduce((sum,item)=>sum+(marketPriceFor(item.id)?item.qty*marketPriceFor(item.id).price:0),0);
  const latestMarketUpdate=portfolioHoldings.map(item=>marketPriceFor(item.id)?.lastUpdatedAt).filter(Boolean).sort().pop();
  const hasMarketValue=portfolioHoldings.length>0&&missingMarketPrices<portfolioHoldings.length;
  const portfolioNote=!portfolioHoldings.length?'No net holdings from recorded activity':missingMarketPrices?`${missingMarketPrices} of ${portfolioHoldings.length} assets need a current price`:`Prices updated ${latestMarketUpdate?new Date(latestMarketUpdate).toLocaleString():'—'}`;
  const taxResults=calculateTaxResults(db.transactions,db.settings.method);
  const gasDone=taxResults.gas.length-taxResults.gasOpen;
  const realizedMetric=!taxResults.supported?'Method unsupported':!taxResults.sales.length&&!gasDone?'No disposals':taxResults.completeCount===taxResults.sales.length?money(taxResults.realizedGain):taxResults.completeCount||gasDone?statusBadge(`Partial · ${money(taxResults.realizedGain)}`,'warning'):'Incomplete';
  const realizedNote=!taxResults.supported?'Choose FIFO, LIFO or Average Cost':!taxResults.sales.length?(gasDone?`No sales. From coins paid as gas (${plural(gasDone,'fee')})`:'No Sell transactions recorded'):`${taxResults.completeCount} of ${taxResults.sales.length} disposals fully priced and matched${gasDone?', gas included':''}`;
  const holdingRows=portfolioHoldings.length?portfolioHoldings.map(item=>{
    const price=marketPriceFor(item.id),value=price?price.price*item.qty:null;
    const allocation=value!==null&&marketValue>0?`${(value/marketValue*100).toFixed(1)}%`:'—';
    const sourceLabel=item.sources.join(', ');
    return `<tr><td><span class="asset-inline"><span class="coin-icon">${esc(item.asset.slice(0,1))}</span><span><b>${esc(item.asset)}</b><small>${esc(sourceLabel||'Tracked activity')}</small></span></span></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${price?money(price.price):'—'}</td><td>${value===null?'—':money(value)}</td><td>${allocation}</td></tr>`;
  }).join(''):'<tr><td colspan="5" class="empty-state">Add or import transactions to see estimated asset balances here.</td></tr>';
  const chainWallets=db.wallets.filter(wallet=>!isImportedWallet(wallet));
  const walletBalanceRows=chainWallets.length?chainWallets.map(wallet=>{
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
      <div class="section-heading"><div><span class="section-eyebrow">WALLET RECONCILIATION</span><h2>Wallet balances</h2><p class="small">Software balance is calculated from imported activity. On-chain balance is the latest read-only network check.</p></div><div class="table-actions"><button class="btn alt" id="refreshAllWalletBalances" type="button" ${chainWallets.length?'':'disabled'} onclick="checkAllWalletApiBalances()">Refresh all</button><a class="subtle-link" href="wallets.html">Manage wallets →</a></div></div>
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
const isImportedWallet=wallet=>Boolean(wallet.accountId);
const walletProfileKey=wallet=>walletKeyCase(wallet.accountId||`${wallet.network}:${String(wallet.address||'').trim()}`);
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
        return (address&&(item.network==='solana'?name===address:name.toLowerCase()===address.toLowerCase()))||name.toLowerCase()===String(item.name||'').trim().toLowerCase();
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
    if(!choices.has(key))choices.set(key,isImportedWallet(wallet)?{key,kind:'imported',name:wallet.name,detail:wallet.origin||'Imported wallet',title:wallet.description||'',count:0,wallet}
      :{key,kind:'wallet',name:wallet.name,detail:`${walletProfileNetwork(wallet)?.name||wallet.network} · ${shortAddress(wallet.address)}`,title:wallet.address,count:0,wallet});
  }
  for(const sync of db.walletSyncs){
    const network=syncNetwork(sync);if(!network)continue;
    const key=walletKeyCase(`${network.id}:${sync.address}`);
    if(!choices.has(key))choices.set(key,{key,kind:'wallet',name:shortAddress(sync.address),detail:network.name,title:sync.address,count:0});
  }
  for(const tx of db.transactions){
    const key=keyOf(tx);
    if(!choices.has(key)){
      const exchange=/^(exchange|imported|other):/.test(key)&&!tx.network;
      choices.set(key,key===NO_WALLET?{key,kind:'none',name:'No wallet',detail:'Entered without a wallet',title:'',count:0}
        :{key,kind:exchange?'imported':'wallet',name:exchange?String(tx.wallet||walletSourceName(tx)):tx.network&&tx.wallet?shortAddress(tx.wallet):walletSourceName(tx),detail:exchange?(key.startsWith('exchange:')?'Exchange':'Imported wallet'):tx.network||'Wallet',title:String(tx.wallet||''),count:0});
    }
    choices.get(key).count++;
  }
  const order={wallet:0,imported:1,none:2};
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
// The slim wallet row at the top of Wallets, Transactions and Wallet Sync: a dropdown, one line of facts, buttons.
function walletBarHtml({choices,selected='',all='',onchange,meta='',title='',actions='',note=()=>''}){
  // The address is only spelled out when two wallets would otherwise read the same.
  const short=choice=>`${choice.name} · ${choice.detail.split(' · ')[0]}`,labels=choices.map(short);
  const text=choice=>labels.filter(label=>label===short(choice)).length>1?`${choice.name} · ${choice.detail}`:short(choice);
  const option=choice=>`<option value="${esc(choice.key)}" ${choice.key===selected?'selected':''}>${esc(text(choice))} (${choice.count.toLocaleString('en-US')})${esc(note(choice))}</option>`;
  const group=(kind,label)=>{const list=choices.filter(choice=>choice.kind===kind);return list.length?`<optgroup label="${label}">${list.map(option).join('')}</optgroup>`:''};
  return `<section class="wallet-bar"><label for="walletPicker">Wallet</label><select id="walletPicker" class="sync-busy-disable" onchange="${onchange}">${all?`<option value="" ${selected?'':'selected'}>${esc(all)}</option>`:''}${group('wallet','Blockchain wallets')}${group('imported','Imported wallets')}${group('none','Other')}</select><div class="wallet-bar-meta" title="${esc(title)}">${meta}</div>${actions?`<div class="row">${actions}</div>`:''}</section>`;
}
function chooseWalletView(key){
  if(key)sessionStorage.setItem(WALLET_VIEW_KEY,key);else sessionStorage.removeItem(WALLET_VIEW_KEY);
  // Redraw for the new wallet, keeping the other filters as they were.
  const filters=[...document.querySelectorAll('.filter-grid input,.filter-grid select')].filter(el=>el.value).map(el=>[el.id,el.value]);
  render();
  let last=null;
  for(const[id,value]of filters){
    const el=document.getElementById(id);
    if(el&&(el.tagName!=='SELECT'||[...el.options].some(option=>option.value===value))){el.value=value;last=el}
  }
  last?.dispatchEvent(new Event('input'));
  document.getElementById('walletPicker')?.focus({preventScroll:true});
}
function transactions(){
  const choices=walletChoices(),chosen=chosenWallet(choices),scoped=transactionsOfWallet(db.transactions,chosen);
  const countFor=tab=>{
    if(tab==='unlabelled')return scoped.filter(TxFlows.needsLabel).length;
    if(tab==='review')return scoped.filter(t=>t.status==='Needs review').length;
    if(tab==='priced')return scoped.filter(t=>Number(t.price)>0).length;
    if(tab==='unpriced')return scoped.filter(t=>!(Number(t.price)>0)).length;
    return scoped.length;
  };
  const tabs=[
    ['all','All transactions'],
    ['unlabelled','Unlabelled'],
    ['review','Needs review'],
    ['priced','Priced'],
    ['unpriced','Unpriced']
  ];
  const filteredByTab=()=>{
    if(transactionTab==='unlabelled')return scoped.filter(TxFlows.needsLabel);
    if(transactionTab==='review')return scoped.filter(t=>t.status==='Needs review');
    if(transactionTab==='priced')return scoped.filter(t=>Number(t.price)>0);
    if(transactionTab==='unpriced')return scoped.filter(t=>!(Number(t.price)>0));
    return scoped;
  };
  const transactionIndexByReference=new Map(db.transactions.map((tx,index)=>[tx,index]));
  const selectedTransactionIndices=new Set();
  let visibleTransactions=[];
  const assetOptions=[...new Set(scoped.map(WalletSync.assetId).filter(Boolean))].map(id=>[id,WalletSync.assetLabel(id)]).sort((a,b)=>a[1].localeCompare(b[1]));
  const typeOptions=[...new Set(scoped.map(tx=>String(tx.type||'').trim()).filter(Boolean))].sort();
  const categoryOptions=[...new Set(scoped.map(transactionCategory))].sort();
  shell('Transactions',`${walletBarHtml({choices,selected:chosen?.key,all:`All wallets (${db.transactions.length.toLocaleString('en-US')})`,onchange:'chooseWalletView(this.value)',title:chosen?.title,meta:chosen?`${plural(chosen.count,'transaction')}`:`${plural(choices.filter(choice=>choice.kind!=='none').length,'wallet')} · ${plural(db.transactions.length,'transaction')}`,actions:chosen&&chosen.kind!=='none'?`<a class="btn alt" href="wallets.html#wallet=${encodeURIComponent(chosen.key)}">Open wallet</a>`:''})}<section class="card"><div class="head"><div><h2>${chosen?`Transactions of ${esc(chosen.name)}`:'Transaction register'}</h2><div class="small">Add, review, categorize, and manually reconcile records against your records.</div></div><div class="row"><button class="btn" onclick="add()">+ Add</button></div></div><div id="flowBar" class="flow-summary"></div>
  <nav class="transaction-tabs" aria-label="Transaction sections">${tabs.map(([tab,label])=>`<button type="button" class="${transactionTab===tab?'active':''}" onclick="setTransactionTab('${tab}')">${esc(label)} <span data-tab-count="${tab}">${countFor(tab)}</span></button>`).join('')}</nav>
  <div class="filter-grid"><label>Search<input id="transactionSearch" placeholder="Asset, type, date"></label><label>Wallet address<input id="transactionWalletAddress" placeholder="Paste full or partial address" autocomplete="off"></label><label>Asset<select id="transactionAsset"><option value="">All assets</option>${assetOptions.map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label><label>Type<select id="transactionType"><option value="">All types</option>${typeOptions.map(type=>`<option value="${esc(type)}">${esc(type)}</option>`).join('')}</select></label><label>Category<select id="transactionCategoryFilter"><option value="">All categories</option>${categoryOptions.map(category=>`<option value="${esc(category)}">${esc(category)}</option>`).join('')}</select></label><label>Review status<select id="transactionStatus"><option value="">All statuses</option><option>Needs review</option><option>Reviewed</option></select></label><label>Reconciliation<select id="transactionReconciliation"><option value="">All</option><option value="yes">Reconciled</option><option value="no">Not reconciled</option></select></label><label>From date<input id="transactionFrom" type="date"></label><label>To date<input id="transactionTo" type="date"></label></div>
  <p id="transactionSummary" class="small" aria-live="polite"></p><div class="transaction-bulk-toolbar" role="group" aria-label="Label or reconcile in bulk"><label class="transaction-select-all"><input id="selectAllTransactions" type="checkbox">Select all found</label><span id="transactionSelectionCount" class="small" aria-live="polite">0 selected</span><span class="transaction-selection-scope small">Selection applies to the current tab and filters.</span><select id="transactionBulkLabel" aria-label="Label for the selected transactions">${bulkLabelOptions()}</select><button id="labelSelectedTransactions" class="btn" type="button" disabled>Apply label</button><button id="clearTransactionSelection" class="btn alt" type="button" disabled>Clear selection</button><button id="reconcileSelectedTransactions" class="btn" type="button" disabled>Reconcile selected</button><span id="transactionBulkStatus" class="small transaction-selection-status" aria-live="polite"></span></div><div id="table"></div></section>`);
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
    document.getElementById('labelSelectedTransactions').disabled=count===0||document.getElementById('transactionBulkLabel').value==='none';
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
      const haystack=[tx.asset,WalletSync.assetLabel(WalletSync.assetId(tx)),tx.type,transactionCategory(tx),tx.date,tx.wallet,tx.source].join(' ').toLowerCase();
      const walletFields=[tx.wallet,tx.from,tx.to].map(value=>String(value||'').trim().toLowerCase());
      return (!query||haystack.includes(query))&&
        (!walletAddress||walletFields.some(value=>value.includes(walletAddress)))&&
        (!asset||WalletSync.assetId(tx)===asset)&&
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
    pagedTable(document.getElementById('table'),results,{key:JSON.stringify([transactionTab,chosen?.key,query,walletAddress,asset,type,category,status,reconciliation,from,to]),indices:transactionIndexByReference,
      onDraw:()=>document.querySelectorAll('.transaction-select').forEach(input=>{input.checked=selectedTransactionIndices.has(Number(input.dataset.transactionIndex))})});
    showFlowBar({name:chosen?chosen.name:'All wallets',rows:scoped,from,to,asset,sync:walletSyncOf(walletOfChoice(chosen)),refresh:updateTable});
    document.querySelectorAll('[data-tab-count]').forEach(element=>{element.textContent=countFor(element.dataset.tabCount)});
    document.getElementById('transactionSummary').textContent=`Found ${results.length.toLocaleString('en-US')} of ${filteredByTab().length.toLocaleString('en-US')} transactions in this section${chosen?` for ${chosen.name}`:''}.`;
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
  document.getElementById('transactionBulkLabel').addEventListener('change',updateSelectionControls);
  document.getElementById('labelSelectedTransactions').addEventListener('click',()=>{
    const targets=Array.from(selectedTransactionIndices,index=>db.transactions[index]).filter(Boolean);
    const result=applyLabel(targets,document.getElementById('transactionBulkLabel').value);
    selectedTransactionIndices.clear();updateTable();
    document.getElementById('transactionBulkStatus').textContent=labelMessage(result);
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
  if(!['all','unlabelled','review','priced','unpriced'].includes(tab))return;
  if(tab!==transactionTab)playEntrance('section-enter');
  transactionTab=tab;
  render();
}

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
// Record numbers only ever go up, so two records never share one.
let lastRecordId=0;
function newRecordId(){lastRecordId=Math.max(lastRecordId+1,Date.now()*1000);return lastRecordId}
// Older versions picked numbers at random, which could repeat in one import. The first record keeps its number.
function repairRecordIds(){
  const used=new Set(),journal=new Map(db.journalEntries.map(entry=>[entry.id,entry]));let repaired=0;
  for(const tx of db.transactions)lastRecordId=Math.max(lastRecordId,Number(tx.id)||0);
  for(const tx of db.transactions){
    const id=Number(tx.id);
    if(id&&!used.has(id)){used.add(id);continue}
    tx.id=newRecordId();used.add(tx.id);repaired++;
    const entry=journal.get(tx.journalEntryId);
    if(entry){entry.transactionId=tx.id;const original=journal.get(entry.reverses);if(original)original.transactionId=tx.id}
  }
  return repaired;
}
// known: the source keys already booked, when the caller has them.
function addImported(tx,known=null){
  const key=tx.sourceKey||importFingerprint(tx);
  if(known?known.has(key):db.transactions.some(t=>String(t.sourceKey||'')===key))return false;
  db.transactions.push({...tx,category:tx.category||defaultCategory(tx.type),reconciled:false,id:newRecordId(),sourceKey:key,status:'Needs review'});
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
const noPriceReason=known=>known?'known token, but Binance does not trade it':'unknown contract, so no price was looked up by name';
async function priceMissingTransactions(transactions,onProgress=()=>{}){
  const missing=transactions.filter(tx=>(borrowedPrice(tx)||!(Number(tx.price)>0))&&!TxFlows.isFake(tx));
  const groups=new Map();
  const tickerOf=tx=>priceTickerOf(WalletSync.assetId(tx)),unpriceable=new Map();
  for(const tx of missing){
    const asset=tickerOf(tx);
    if(!asset){const id=WalletSync.assetId(tx);unpriceable.set(WalletSync.assetLabel(id),WalletSync.isListedId(id));continue}
    if(!groups.has(asset))groups.set(asset,new Set());
    groups.get(asset).add(tx.date);
  }
  const prices=new Map(),failures=[...unpriceable].map(([label,known])=>`${label}: ${noPriceReason(known)}`);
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
    const record=prices.get(`${tickerOf(tx)}|${tx.date}`);
    if(record){
      tx.price=record.price;
      tx.priceSource=`Binance historical daily close (${record.symbol}, UTC)`;
      tx.priceCurrency=db.settings.currency;
      newlyPriced.push(tx);
      updated++;
    }
  }
  // A new price can complete the cost of sales and gas that were waiting for it.
  if(updated){const fresh=new Set(newlyPriced);postPendingTransactions(db.transactions.filter(tx=>fresh.has(tx)||(usesCoinCost(tx)&&!isPosted(tx))))}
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
      const ticker=priceTickerOf(item.id);if(!ticker)throw Error(noPriceReason(WalletSync.isListedId(item.id)));
      const record=await binanceCurrentPrice(ticker,db.settings.currency);
      db.marketPrices[item.id.toUpperCase()]={source:'Binance',symbol:record.symbol,price:record.price,currency:db.settings.currency,lastUpdatedAt:new Date().toISOString()};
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
async function bookWalletHistory(address,chainId,fetched,extra={}){
  const network=WalletSync.networkByChain(chainId);
  const accountId=`${network.id}:${String(address).toLowerCase()}`;
  const keys=new Set(db.transactions.map(tx=>String(tx.sourceKey||'')));
  const movements=new Map();
  for(const tx of db.transactions)if(tx.accountId===accountId&&tx.txHash){const key=WalletSync.movementKey(tx);movements.set(key,(movements.get(key)||0)+1)}
  const take=key=>{const count=movements.get(key)||0;if(count>0){movements.set(key,count-1);return true}return false};
  const fresh=[];let already=0;
  for(const record of fetched.records){if(keys.has(record.sourceKey)){take(WalletSync.movementKey(record));already++}else fresh.push(record)}
  const start=db.transactions.length;let added=0;
  for(const record of fresh){if(take(WalletSync.movementKey(record))){already++;continue}if(addImported(record,keys)){added++;keys.add(record.sourceKey)}else already++}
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
  try{await saveOrUndo()}catch(error){throw Error(`The ${fetched.records.length.toLocaleString('en-US')} records of this wallet could not be saved, so nothing was changed. ${storageLimitText(error)}`)}
  return {added,already,imported,sync,id};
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
  try{booked=await bookWalletHistory(address,chainId,fetched,{lastSyncedAt:new Date().toISOString(),lastBlock:fetched.lastBlock,fullHistory:true})}catch(error){
    syncState.busy=false;render();
    setSyncMessage(error.message,'error');
    return;
  }
  const {added,already,imported,sync,id}=booked;
  syncState.fetched[id]=fetched;delete syncState.causes[id];syncState.selected=id;syncState.busy=false;
  const stats=fetched.stats;
  const summary=`Synced ${fetched.records.length} on-chain records: ${added} new, ${already} already in the software.${stats.failed?` ${stats.failed} failed transaction${stats.failed===1?' was':'s were'} booked as gas only.`:''}${stats.zeroValue?` ${stats.zeroValue} zero-value transfer${stats.zeroValue===1?' was':'s were'} ignored: these are address-poisoning attempts, so never copy a recipient address from this wallet's history.`:''}${stats.hiddenSkipped?` ${stats.hiddenSkipped} record${stats.hiddenSkipped===1?'':'s'} of removed fake tokens skipped.`:''}`;
  render();setSyncMessage(summary,'ok');
  await checkWalletBalances(id,summary,'real',imported);
}
// Books what happened since the last sync, so a live balance is never compared with older records. Returns the new records.
async function catchUpWallet(sync,key){
  if(!Number(sync?.lastBlock))return [];
  const {id,address,chainId}=sync;
  // Starts a few blocks early: the explorer lists some transfers later than others. Known records are not added twice.
  // Older versions could stop in the middle of a long history. Such a wallet is read from the beginning once, which adds what is missing.
  const complete=sync.fullHistory===true;
  const raw=await WalletSync.fetchHistory({address,chainId,key,startblock:complete?Math.max(0,Number(sync.lastBlock)-50):0,fetchJson:etherscanFetchJson});
  const fetched=WalletSync.normalizeHistory(raw,{address,chainId,hiddenContracts:hiddenContractsFor(chainId)});
  const keys=new Set(db.transactions.map(tx=>String(tx.sourceKey||'')));
  if(complete&&fetched.records.every(record=>keys.has(record.sourceKey)))return [];
  // The totals of the last full sync stay as they are: this read covers only the newest blocks.
  const {lastAdded,lastAlready}=sync;
  const {datasetCounts,stats,zeroValueByContract}=complete?sync:{...fetched,datasetCounts:Object.fromEntries(Object.entries(raw).map(([action,rows])=>[action,rows.length]))};
  const {imported}=await bookWalletHistory(address,chainId,fetched,{datasetCounts,stats,zeroValueByContract,lastAdded,lastAlready,lastSyncedAt:new Date().toISOString(),lastBlock:Math.max(Number(sync.lastBlock),fetched.lastBlock),fullHistory:true});
  const full=syncState.fetched[id];
  if(full){
    const have=new Set(full.records.map(record=>record.sourceKey));
    full.records.push(...fetched.records.filter(record=>!have.has(record.sourceKey)));
    full.failedHashes=[...new Set([...(full.failedHashes||[]),...fetched.failedHashes])];
  }
  if(imported.length)delete syncState.causes[id];
  return imported;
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
      Object.assign(live,{qty:chain.qty,qtyExact:chain.qtyExact,rawValue:chain.rawValue,fee:chain.fee,feeAsset:chain.feeAsset,feeRawWei:chain.feeRawWei,type:flowDirection(live)===flowDirection(chain)?live.type:chain.type,status:'Needs review'});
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
  const record={date:today,time:new Date().toISOString(),asset:row.asset,type:row.difference>0?'Deposit':'Withdrawal',category:'Other',qty:Math.abs(row.difference),qtyExact:row.differenceExact?row.differenceExact.replace('-',''):undefined,price:0,fee:0,wallet:sync.address,chainId:sync.chainId,network:network.name,accountId:`${network.id}:${sync.address.toLowerCase()}`,tokenContract:row.contract||undefined,source:'balance-adjustment',sourceKey:`balance-adjustment:${sync.chainId}:${sync.address.toLowerCase()}:${key}:${Date.now()}`,notes:`Balance adjustment to on-chain balance checked ${new Date(sync.onchain.checkedAt).toLocaleString()}. Reason: ${reason||'not given'}`};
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
  for(const tx of db.transactions)if(Number(tx.chainId||0)===Number(chainId)&&String(tx.tokenContract||'').toLowerCase()===contract&&tx.spam){tx.spam=false;tx.reconciled=false;tx.status='Needs review';delete tx.reconciledAt}
  if(!db.trustedTokens.some(item=>Number(item.chainId)===Number(chainId)&&item.contract===contract))db.trustedTokens.push({chainId:Number(chainId),contract,trustedAt:new Date().toISOString()});
  refreshFakes();
  postPendingTransactions(db.transactions.filter(tx=>Number(tx.chainId||0)===Number(chainId)&&String(tx.tokenContract||'').toLowerCase()===contract));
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
async function checkWalletBalances(id,prefix='',mode='real',toPrice=[]){
  const sync=syncRecord(id);if(!sync||syncState.busy)return;
  syncState.selected=id;
  const key=takeSyncKey();
  if(!key){render();setSyncMessage('Enter your Etherscan API key above to read on-chain balances.','error');return}
  const network=syncNetwork(sync);
  const status=document.getElementById(mode==='fake'?'fakeBalanceStatus':'balanceStatus');
  const caughtUp=[];let catchUpError='',software,flagged;
  const readRecords=()=>{
    software=WalletSync.softwareBalances(db.transactions,sync.address,sync.chainId);
    flagged=new Set(fakeCandidatesFor(sync).map(item=>item.contract));
    if(!software.native)software.native={key:'native',asset:network.nativeAsset,contract:'',qty:0,exact:'0',decimals:18};
  };
  const catchUp=async()=>{
    if(mode!=='real'||catchUpError)return 0;
    if(status)status.textContent=`${prefix?prefix+' ':''}Looking for transactions since the last sync…`;
    try{const added=await catchUpWallet(sync,key);caughtUp.push(...added);return added.length}
    catch(error){catchUpError=error.message;return 0}
  };
  syncState.busy=true;
  try{
  await catchUp();readRecords();
  const entries=Object.values(software).filter(entry=>mode==='fake'?flagged.has(entry.key):!flagged.has(entry.key));
  const balances=mode==='fake'&&sync.onchain?{...sync.onchain.balances}:{};
  if(mode==='real'&&sync.onchain)for(const [entryKey,value] of Object.entries(sync.onchain.balances))if(flagged.has(entryKey))balances[entryKey]=value;
  const readBalances=async list=>{let done=0;for(const entry of list){
    done++;
    if(status)status.textContent=`${prefix?prefix+' ':''}Reading on-chain balance ${done} of ${list.length} (${entry.asset})…`;
    if(entry.key.startsWith('symbol:')){balances[entry.key]={asset:entry.asset,contract:'',error:'No token contract recorded (manual or CSV record), so the chain cannot be checked.'};continue}
    try{
      const params=entry.key==='native'?{chainid:sync.chainId,module:'account',action:'balance',address:sync.address,tag:'latest',apikey:key}:{chainid:sync.chainId,module:'account',action:'tokenbalance',contractaddress:entry.contract,address:sync.address,tag:'latest',apikey:key};
      const raw=await WalletSync.callEtherscan(params,{fetchJson:etherscanFetchJson,network});
      const decimals=entry.key==='native'?18:Number(entry.decimals);
      if(!Number.isInteger(decimals))throw Error('Token decimals unknown.');
      balances[entry.key]={asset:entry.asset,contract:entry.contract,exact:WalletSync.toDecimalString(String(raw),decimals)};
      balances[entry.key].qty=Number(balances[entry.key].exact);
    }catch(error){balances[entry.key]={asset:entry.asset,contract:entry.contract,error:error.message}}
    await new Promise(resolve=>setTimeout(resolve,220));
  }};
  await readBalances(entries);
  // A busy wallet can receive a transfer while its balances are being read. Such a gap closes by reading both again.
  for(let round=0;round<3&&mode==='real';round++){
    if(!WalletSync.compareBalances(software,balances).some(row=>row.status==='difference'&&!flagged.has(row.key)))break;
    const before=software;
    if(!await catchUp())break;
    readRecords();
    await readBalances(Object.values(software).filter(entry=>!flagged.has(entry.key)&&(entry.exact!==before[entry.key]?.exact||!balances[entry.key])));
  }
  sync.onchain={checkedAt:mode==='fake'&&sync.onchain?sync.onchain.checkedAt:new Date().toISOString(),fakeCheckedAt:mode==='fake'?new Date().toISOString():sync.onchain?.fakeCheckedAt,balances};
  syncState.busy=false;save();render();
  if(mode==='fake'){setSyncMessage(`Read the on-chain balance of ${entries.length} flagged token${entries.length===1?'':'s'}. Spoofed tokens usually show a balance that does not match their transfers.`,'ok');return}
  const rows=WalletSync.compareBalances(software,balances).filter(row=>!flagged.has(row.key));
  const differences=rows.filter(row=>row.status==='difference').length;
  const news=(caughtUp.length?`Added ${caughtUp.length} new transaction${caughtUp.length===1?'':'s'} since the last sync. `:'')+(catchUpError?`New transactions could not be read (${catchUpError}), so a difference may only mean the records are older than the balance. `:'');
  const message=`${prefix?prefix+' ':''}${news}Real tokens: ${rows.filter(row=>row.status==='match').length} match, ${differences} with a difference.${differences?' Use "Find causes" in step 3.':''}`;
  setSyncMessage(message,differences||catchUpError?'warn':'ok');
  const unpriced=[...toPrice,...caughtUp].filter(TxFlows.counts);
  if(unpriced.length)await updateImportedPrices(unpriced,'syncMessage',message);
  }finally{syncState.busy=false}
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
  const body=rows.map(row=>balanceRowHtml(sync,row,row.contract?WalletSync.isOfficialContract(sync.chainId,row.contract)?' <span class="tag official-tag">Official</span>':WalletSync.isKnownToken(sync.chainId,row.contract)?' <span class="tag official-tag">Known</span>':' <span class="tag">Not in directory</span>':'')).join('');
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
  const cardLimit=syncState.fakeLimit||50;
  const cards=candidates.slice(0,cardLimit).map(item=>{
    const spoofed=new Set(item.spoofedIds||[]);
    const done=item.records.filter(tx=>tx.spam&&tx.reconciled).length;
    const chain=onchain[item.contract];
    const softQty=software[item.contract]?software[item.contract].qty:0;
    const txRows=listRows([...item.records].sort((a,b)=>String(b.time||b.date).localeCompare(String(a.time||a.date))),tx=>{
      const out=String(tx.type).toLowerCase()==='withdrawal';
      const counterparty=out?tx.to:tx.from;
      const flag=spoofed.has(tx.id)?'<span class="tag pending">Spoofed: your wallet never signed this</span>':out?'<span class="tag">Sent</span>':'<span class="tag">Received, unsolicited</span>';
      return `<tr class="${tx.spam&&tx.reconciled?'reconciled-row':''}"><td><input type="checkbox" class="fake-tx-pick" data-contract="${esc(item.contract)}" value="${Number(tx.id)}" aria-label="Select transaction"></td><td>${esc(tx.date||'')}</td><td class="${out?'negative-amount':'positive-amount'}">${out?'−':'+'}${preciseQty(tx.qty)}</td><td><span class="sync-address-link" title="${esc(counterparty||'')}">${esc(shortAddress(counterparty))}</span></td><td>${txLink(tx.txHash)}</td><td>${flag}</td><td>${tx.spam&&tx.reconciled?statusBadge('Reconciled as fake','complete'):statusBadge('Not reconciled','unavailable')}</td></tr>`;
    },7);
    return `<details class="fake-card ${done===item.records.length&&item.records.length?'all-done':''}"><summary><input type="checkbox" class="fake-pick" value="${esc(item.contract)}" ${item.verdict==='likely'?'checked':''} aria-label="Select token ${esc(item.symbol)}" onclick="event.stopPropagation()"><span class="fake-card-title"><b>${esc(item.symbol||'?')}</b> <span class="small">${esc(item.name)}</span> ${item.verdict==='likely'?statusBadge('Likely fake','warning'):statusBadge('Review','unavailable')} ${item.excluded||item.records.every(tx=>tx.spam)?'<span class="tag">Left out of totals</span>':'<span class="tag pending">Still counted</span>'}<small class="sync-meta"><a href="${network.explorer}/token/${esc(item.contract)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(shortAddress(item.contract))}</a> · ${item.reasons.map(esc).join(' · ')}</small></span><span class="fake-card-stats"><span><small>SOFTWARE</small><b>${preciseQty(softQty)}</b></span><span><small>API</small><b>${chain&&Number.isFinite(chain.qty)?preciseQty(chain.qty):'—'}</b></span><span><small>RECONCILED</small><b>${done} / ${item.records.length}</b></span></span></summary>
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
  const tokenSection=candidates.length?`<div class="split-block"><h3>Fake tokens and their transactions</h3><p class="small">Open a token to check each of its transactions. Tokens marked <b>Left out of totals</b> are already ignored everywhere; press <b>Not fake</b> if one is real. <b>Confirm as fake and reconcile</b> keeps the records in the register, tagged Fake, but leaves them out of holdings, pricing and tax. <b>Remove</b> deletes them from the books and hides the token from later syncs.</p><div class="row cause-toolbar"><button type="button" class="btn alt" onclick="checkWalletBalances('${sync.id}','','fake')">Check API balances of fake tokens</button><button type="button" class="btn alt" onclick="reconcileSelectedFake('${sync.id}',true)">Confirm selected transactions as fake</button><button type="button" class="link" onclick="reconcileSelectedFake('${sync.id}',false)">Reopen selected</button><button type="button" class="btn warn" onclick="removeFakeTokens('${sync.id}')">Remove selected tokens</button></div><p id="fakeBalanceStatus" class="small" aria-live="polite"></p>${cards}${candidates.length>cardLimit?`<button type="button" class="btn alt" onclick="syncState.fakeLimit=${cardLimit+100};render()">Show more tokens (${(candidates.length-cardLimit).toLocaleString('en-US')} left)</button>`:''}</div>`:`<p class="small">${statusBadge('No suspicious tokens','complete')} in this wallet.</p>`;
  const hiddenSection=hidden.length?`<details class="cause-card"><summary><span><b>Removed tokens</b> <span class="tag">${hidden.length}</span></span><small>Hidden from syncs and balances. Restore one if it was real.</small></summary><div class="tablewrap"><table><thead><tr><th>TOKEN</th><th>CONTRACT</th><th>RECORDS</th><th>REMOVED</th><th></th></tr></thead><tbody>${hiddenRows}</tbody></table></div></details>`:'';
  return `${restoreBanner}${summary}${tokenSection}${poisonSection}${hiddenSection}`;
}
const syncStepHead=(n,title,text,actions='')=>`<div class="section-heading sync-step-head"><div><span class="section-eyebrow">STEP ${n}</span><h2>${title}</h2><p class="small">${text}</p></div><div class="row">${actions}</div></div>`;
// Steps 2 to 4 of a synced wallet: shown on Wallet Sync and on the opened wallet.
function syncStepsHtml(sync){
  return `
  <section class="card section" id="step-balances">${syncStepHead(2,'Real tokens: software vs API balance','The network coin and every token not flagged as fake: the balance in the software, the live API (on-chain) balance, and the difference.',`<button type="button" class="btn" onclick="checkWalletBalances('${sync.id}')">Check balances</button>`)}<p id="balanceStatus" class="small" aria-live="polite"></p>${syncStepBalances(sync)}</section>
  <section class="card section" id="step-fix">${syncStepHead(3,'Fix differences','Find what is causing each difference and fix it with one click. Every change reverses posted journal entries for audit.',`<button type="button" class="btn sync-busy-disable" onclick="findDifferenceCauses('${sync.id}')">Find causes</button>`)}${syncStepFix(sync)}</section>
  <section class="card section" id="step-fake">${syncStepHead(4,'Fake tokens and fake transactions','Scam tokens and address-poisoning transfers, kept apart from your real tokens. Check each transaction, then confirm and reconcile it as fake, or remove the token.')}${syncStepFake(sync)}</section>`;
}
function walletSync(){
  if(syncState.selected&&!syncRecord(syncState.selected))syncState.selected=null;
  if(!syncState.selected&&db.walletSyncs.length)syncState.selected=db.walletSyncs[db.walletSyncs.length-1].id;
  const sync=syncState.selected?syncRecord(syncState.selected):null;
  const networkOptions=WalletSync.NETWORKS.map(network=>`<option value="${network.chainId}" ${sync&&Number(sync.chainId)===network.chainId?'selected':''}>${esc(network.name)}</option>`).join('');
  const keyNote=syncState.key?`<span class="small">Key held in memory for this page. <button type="button" class="link" onclick="forgetSyncKey()">Forget key</button></span>`:`<span class="small">Not saved. Kept in memory only while this page is open.</span>`;
  const syncKeyOf=item=>walletKeyCase(`${syncNetwork(item).id}:${item.address}`),known=new Map(walletChoices().map(choice=>[choice.key,choice]));
  const differences=item=>{
    if(!item.onchain)return null;
    const flagged=new Set(fakeCandidatesFor(item).map(token=>token.contract));
    return WalletSync.compareBalances(WalletSync.softwareBalances(db.transactions,item.address,item.chainId),storedBalances(item)).filter(row=>!flagged.has(row.key)&&row.status==='difference').length;
  };
  const stateText=count=>count===null?'Not checked':count?plural(count,'difference'):'Balanced';
  let syncBar='';
  if(sync){
    const synced=db.walletSyncs.filter(syncNetwork),choices=synced.map(item=>({kind:'wallet',name:shortAddress(item.address),detail:syncNetwork(item).name,count:0,...known.get(syncKeyOf(item)),key:item.id,sync:item})),count=differences(sync);
    syncBar=walletBarHtml({choices,selected:sync.id,onchange:'selectSyncedWallet(this.value)',title:`${sync.address}${sync.lastSyncedAt?` · last synced ${new Date(sync.lastSyncedAt).toLocaleString()}`:''}`,note:choice=>` · ${stateText(differences(choice.sync))}`,
      meta:`<a href="${syncNetwork(sync).explorer}/address/${esc(sync.address)}" target="_blank" rel="noopener">${esc(shortAddress(sync.address))}</a> · Last synced: ${sync.lastSyncedAt?new Date(sync.lastSyncedAt).toLocaleDateString():sync.csvImportedAt?`CSV import, ${new Date(sync.csvImportedAt).toLocaleDateString()}`:'never'} ${statusBadge(stateText(count),count===null?'unavailable':count?'warning':'complete')}`,
      actions:`<button type="button" class="btn sync-busy-disable" onclick="resyncWallet('${sync.id}')">Re-sync</button><a class="btn alt" href="wallets.html#wallet=${encodeURIComponent(syncKeyOf(sync))}">Open wallet</a><button type="button" class="btn alt sync-busy-disable" onclick="forgetSyncedWallet('${sync.id}')">Remove</button>`});
  }
  const dataset=sync?.datasetCounts?WalletSync.DATASETS.filter(item=>item.action in sync.datasetCounts).map(item=>`<li class="done"><span>${esc(item.label)}</span><b>${sync.datasetCounts[item.action]}</b></li>`).join(''):'';
  const walletSteps=sync?syncStepsHtml(sync):'';
  shell('Wallet Sync',`${syncBar}<section class="card sync-hero">${syncStepHead(1,'Sync a wallet','Paste a wallet address, or the whole Etherscan address link, and press Sync. The full history is read from the block explorer.')}
  <div class="sync-form"><div class="field sync-address"><label for="syncAddress">Wallet address or Etherscan link</label><input id="syncAddress" placeholder="0x… or https://etherscan.io/address/0x…" autocomplete="off" spellcheck="false" value="${sync?esc(sync.address):''}"></div><div class="field"><label for="syncNetwork">Network</label><select id="syncNetwork">${networkOptions}</select></div><div class="field"><label for="syncKey">Etherscan API key</label><input id="syncKey" type="password" autocomplete="off" placeholder="${syncState.key?'Key held for this page':'Paste your API key'}">${keyNote}</div><button type="button" class="btn sync-busy-disable" onclick="startWalletSync()">Sync wallet</button></div>
  <p id="syncMessage" class="sync-message" aria-live="polite"></p><ul id="syncProgress" class="sync-progress">${dataset}</ul>
  <details class="sync-detail"><summary>What is pulled from the explorer</summary><p class="small">Normal transactions with gas fees, method and nonce; internal (contract) transfers; ERC-20 token transfers with contract, name and exact decimals; ERC-721 and ERC-1155 NFTs with token IDs; and, on Ethereum, staking withdrawals and mined blocks. Failed transactions are booked as gas only. Zero-value spam transfers are ignored. History beyond Etherscan's 10,000-row limit is read in windows, and nothing is saved until every page has loaded. Use a public address only; never enter a seed phrase or private key.</p></details></section>
  ${walletSteps}
  <details class="card section sync-other"><summary><b>Bitcoin and Solana</b> <small>Basic sync from public APIs (balance check is on the Wallets page)</small></summary><div class="import-network-grid">
    <section class="import-network"><h3>Bitcoin</h3><p class="small">Reads up to 1,000 transactions from mempool.space.</p><div class="field"><label for="bitcoinAddress">Public Bitcoin address</label><input id="bitcoinAddress" placeholder="bc1... or legacy address" autocomplete="off"></div><button class="btn" onclick="syncBitcoinAddress()">Sync Bitcoin</button><span id="bitcoinSyncStatus" class="small" aria-live="polite"></span></section>
    <section class="import-network"><h3>Solana</h3><p class="small">Fetches confirmed history from public RPC. Older history may be unavailable.</p><div class="field"><label for="solanaAddress">Public Solana address</label><input id="solanaAddress" placeholder="Base58 public address" autocomplete="off"></div><button class="btn" onclick="syncSolanaAddress()">Sync Solana</button><span id="solanaSyncStatus" class="small" aria-live="polite"></span></section>
  </div></details>`);
  const address=document.getElementById('syncAddress');
  address.addEventListener('input',()=>{const parsed=WalletSync.parseAddressInput(address.value);if(parsed.network)document.getElementById('syncNetwork').value=String(parsed.network.chainId)});
  if(syncState.busy)document.querySelectorAll('.sync-busy-disable').forEach(button=>button.disabled=true);
}
async function syncBitcoinAddress(address=document.getElementById('bitcoinAddress').value.trim(),statusId='bitcoinSyncStatus'){
  const status=document.getElementById(statusId);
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
    postPendingTransactions(imported);markWalletSynced(`bitcoin:${normalized}`);save();
    const message=`Bitcoin sync complete: ${added} added, ${duplicates} duplicates skipped. Review movements and fee allocation.`;
    render();
    const nextStatus=document.getElementById(statusId);
    if(nextStatus)nextStatus.textContent=message;
    await updateImportedPrices(imported,statusId,message);
  }catch(error){status.textContent=`Bitcoin sync failed: ${error.message} You can safely try again.`}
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
async function syncSolanaAddress(address=document.getElementById('solanaAddress').value.trim(),statusId='solanaSyncStatus'){
  const status=document.getElementById(statusId);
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
    postPendingTransactions(imported);markWalletSynced(`solana:${address}`);save();
    const unknownMints=new Set(mapped.map(WalletSync.assetId).filter(id=>!WalletSync.isListedId(id))).size;
    const message=`Solana sync complete: ${added} added, ${duplicates} duplicates skipped from ${signatures.length} confirmed signatures${unavailable?`; ${unavailable} transaction details unavailable from the RPC`:''}. ${unknownMints?`${plural(unknownMints,'token')} not in the token directory: check before you trust ${unknownMints===1?'it':'them'}. `:''}Older history may be unavailable from the provider.`;
    render();
    const nextStatus=document.getElementById(statusId);
    if(nextStatus)nextStatus.textContent=message;
    await updateImportedPrices(imported,statusId,message);
  }catch(error){status.textContent=`Solana sync failed: ${error.message} You can safely try again.`}
}

function accounts(){shell('Chart of Accounts',`<section class="card"><div class="head"><h2>Ledger accounts</h2><button class="btn" onclick="newAccount()">+ Add account</button></div><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th></tr></thead><tbody>${db.accounts.map(a=>`<tr><td>${esc(a[0])}</td><td>${esc(a[1])}</td><td>${esc(a[2])}</td></tr>`).join('')}</tbody></table></section><div class="notice">Automatic journals use the standard cash, crypto asset, fee, realized gain/loss, and rewards accounts. Movement transactions remain pending until wallet/account mapping is available.</div>`)}
function newAccount(){let c=prompt('Account code?');if(!c)return;let n=prompt('Account name?');if(!n)return;let t=prompt('Type: Asset, Liability, Equity, Income or Expense','Asset');if(t){db.accounts.push([c,n,t]);save();render()}}
function retryJournalPosting(){
  postPendingTransactions(db.transactions.filter(tx=>!isPosted(tx)));
  save();render();
}
function usesUSTaxProfile(){
  return /^(us|usa|united states|united states of america)$/i.test(String(db.settings.country||'').trim());
}
// Gas paid in coins, added up per day and purchase date: single fees are too small to round to cents.
function usGasDispositionRows(result,year){
  const groups=new Map();
  for(const item of result.gas.filter(item=>transactionYear(item.tx)===year))for(const match of item.matches){
    const known=match.basis!==null&&item.value!==null,key=[item.tx.date,item.assetId,match.date,known].join('|');
    if(!groups.has(key))groups.set(key,{sale:{tx:{id:'',date:item.tx.date},asset:item.asset},match:{date:match.date,quantity:0,basis:known?0:null},proceeds:known?0:null,gain:known?0:null,term:isLongTermHolding(match.date,item.tx.date),gas:0});
    const group=groups.get(key),worth=item.value===null?null:item.value*match.quantity/item.qty;
    group.gas++;group.match.quantity+=match.quantity;
    if(known){group.match.basis+=match.basis;group.proceeds+=worth;group.gain+=worth-match.basis}
  }
  return [...groups.values()];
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
  }).concat(usGasDispositionRows(result,year));
}
function usTaxIncomeRows(transactions,year){
  return transactions.filter(tx=>tx.type==='Reward'&&!TxFlows.isFake(tx)&&transactionYear(tx)===year).map(tx=>({tx,amount:transactionPrice(tx)}));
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
    rows.push([year,item.gas?'Gas paid in coins':'Disposition',sale.asset,match.quantity,match.date||'Unknown',sale.tx.date,term===null?'Unclassified':term?'Long-term':'Short-term',proceeds===null?'':moneyRound(proceeds),match.basis===null?'':moneyRound(match.basis),gain===null?'':moneyRound(gain),gain===null?'Incomplete':'Estimate',item.gas?plural(item.gas,'fee'):sale.tx.id]);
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
  const pending=db.transactions.filter(tx=>!isPosted(tx));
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
  const entryRows=entries.length?listRows(entries,entry=>{
    const debit=(entry.lines||[]).reduce((sum,line)=>sum+journalAmount(line.debit||0),0)/100;
    const credit=(entry.lines||[]).reduce((sum,line)=>sum+journalAmount(line.credit||0),0)/100;
    return `<tr><td>${esc(entry.date)}</td><td><b>${esc(entry.id)}</b></td><td>${esc(entry.transactionId)}</td><td>${esc(entry.memo)}</td><td><span class="tag ${entry.status==='Posted'?'':'pending'}">${esc(entry.status)}</span></td><td>${esc(entry.currency)}</td><td>${moneyIn(debit,entry.currency)}</td><td>${moneyIn(credit,entry.currency)}</td></tr>`;
  },8):'<tr><td colspan="8" class="empty-state">No journal entries have been posted yet.</td></tr>';
  const pendingRows=pending.length?listRows(pending,tx=>`<tr><td>${esc(tx.date)}</td><td>${esc(tx.asset)}</td><td>${esc(tx.type)}</td><td>${money(tx.price>0?val(tx):0)}</td><td><span class="tag pending">${esc(journalStatus(tx))}</span></td><td><button class="btn alt" onclick="editTransaction(${Number(tx.id)})">Review</button></td></tr>`,6):'<tr><td colspan="6" class="empty-state">No transactions are waiting for journal posting.</td></tr>';
  const lineDetails=entries.length?entries.slice(0,LIST_LIMIT).map(entry=>`<details class="journal-detail"><summary>${esc(entry.id)} · ${esc(entry.date)} · ${esc(entry.memo)} (${esc(entry.status)})</summary><div class="tablewrap"><table><thead><tr><th>ACCOUNT</th><th>DETAIL</th><th>DEBIT</th><th>CREDIT</th></tr></thead><tbody>${(entry.lines||[]).map(line=>`<tr><td>${esc(line.accountCode)} · ${esc(line.accountName)}</td><td>${line.asset?`${quantity(line.quantity)} ${esc(line.asset)}`:''}</td><td>${moneyIn(line.debit,entry.currency)}</td><td>${moneyIn(line.credit,entry.currency)}</td></tr>`).join('')}</tbody></table></div></details>`).join(''):'<p class="small">Posted journal lines will appear here.</p>';
  shell('General Ledger',`<div class="grid stats"><section class="card metric-card"><span class="metric-label">Posted entries</span><strong class="metric">${activeCount}</strong><span class="metric-note">Active journal entries</span></section><section class="card metric-card"><span class="metric-label">Pending transactions</span><strong class="metric">${pending.length}</strong><span class="metric-note">Need pricing, basis, or account mapping</span></section><section class="card metric-card"><span class="metric-label">Trial balance</span><strong class="metric">${totalDebit===totalCredit?'Balanced':'Out of balance'}</strong><span class="metric-note">Debits ${moneyIn(totalDebit/100,db.settings.currency)} · Credits ${moneyIn(totalCredit/100,db.settings.currency)}</span></section></div>
  <section class="card"><div class="head"><div><h2>Posting queue</h2><div class="small">Eligible imports post automatically. Retry after fixing price or transaction details.</div></div><button class="btn alt" onclick="retryJournalPosting()">Retry eligible transactions</button></div><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ASSET</th><th>TYPE</th><th>VALUE</th><th>STATUS</th><th></th></tr></thead><tbody>${pendingRows}</tbody></table></div><div class="notice">Unpriced records, unsupported types, fees paid in coins whose cost or price is not known, and movements needing wallet/account mapping remain unposted. They are not forced into balancing suspense entries.</div></section>
  <section class="card section"><h2>Trial balance</h2><div class="tablewrap"><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th><th>DEBIT BALANCE</th><th>CREDIT BALANCE</th></tr></thead><tbody>${trialRows}</tbody><tfoot><tr><th colspan="3">Totals</th><th>${moneyIn(totalDebit/100,db.settings.currency)}</th><th>${moneyIn(totalCredit/100,db.settings.currency)}</th></tr></tfoot></table></div></section>
  <section class="card section"><h2>Journal register</h2><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ENTRY</th><th>TX ID</th><th>MEMO</th><th>STATUS</th><th>CURRENCY</th><th>DEBITS</th><th>CREDITS</th></tr></thead><tbody>${entryRows}</tbody></table></div></section>
  <section class="card section"><h2>Journal lines</h2>${lineDetails}</section>
  <div class="notice">Entries use the current chart of accounts and selected reporting currency. This initial posting engine supports valued buys, complete-basis sells, rewards, and network fees paid in coins with a known cost. It is not a certified accounting system; review the mapping and your accountant’s policies.</div>`);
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
  const gas=usProfile?(currencyReady?result.gas.filter(item=>transactionYear(item.tx)===selectedYear):[]):result.gas,gasDone=gas.filter(item=>item.complete),gasSum=pick=>gasDone.reduce((sum,item)=>sum+pick(item),0),gasGain=gasSum(item=>item.gain);
  const totalProceeds=usProfile?sales.reduce((sum,sale)=>sum+(sale.netProceeds||0),0)+gasSum(item=>item.value):result.totalProceeds;
  const totalBasis=usProfile?sales.reduce((sum,sale)=>sum+sale.costBasis,0)+gasSum(item=>item.costBasis):result.totalKnownBasis;
  const completeSales=sales.filter(sale=>sale.complete);
  const totalGain=completeSales.reduce((sum,sale)=>sum+sale.gain,0)+gasGain;
  const completeCount=usProfile?completeSales.length:result.completeCount;
  const missingPriceCount=usProfile?sales.filter(sale=>sale.grossProceeds===null).length:result.missingPriceCount;
  const unknownBasisCount=usProfile?sales.filter(sale=>sale.unknownQty>1e-10).length:result.unknownBasisCount;
  const shortGain=dispositions.filter(item=>item.term===false&&item.gain!==null).reduce((sum,item)=>sum+item.gain,0);
  const longGain=dispositions.filter(item=>item.term===true&&item.gain!==null).reduce((sum,item)=>sum+item.gain,0);
  const proceedsNote=usProfile?`${selectedYear} tax year · net of recorded fees`:missingPriceCount?`${missingPriceCount} sale${missingPriceCount===1?'':'s'} missing a usable price`:`${sales.length} recorded sale${sales.length===1?'':'s'}`;
  const basisNote=unknownBasisCount?`${unknownBasisCount} disposal${unknownBasisCount===1?'':'s'} with unknown basis`:'Matched from recorded acquisition lots';
  const gainLabel=!result.supported?'Method unsupported':!sales.length&&!gasDone.length?'No disposals':completeCount||gasDone.length?money(totalGain):'Incomplete';
  const gainNote=usProfile?`${money(shortGain)} short-term · ${money(longGain)} long-term`:!result.supported?'Select FIFO, LIFO or Average Cost':`${completeCount} of ${sales.length} sales fully calculated${gasDone.length?` · ${money(gasGain)} from gas`:''}`;
  const legacyRows=sales.length?listRows(sales,sale=>{
    const fee=sale.fee===null?statusBadge('Not available'):money(sale.fee);
    const basis=sale.unknownQty>1e-10?(sale.costBasis?`${money(sale.costBasis)} known · ${quantity(sale.unknownQty)} ${esc(sale.asset)} unknown`:`Unknown · ${quantity(sale.unknownQty)} ${esc(sale.asset)}`):money(sale.costBasis);
    const gain=sale.complete?money(sale.gain):'Incomplete';
    const status=sale.complete?'Calculated':sale.unknownQty>1e-10?'Missing cost basis':sale.grossProceeds===null?'Missing proceeds price':'Fee not valued';
    return `<tr><td>${esc(sale.tx.date)}</td><td><b>${esc(sale.asset)}</b></td><td>${quantity(sale.qty)} ${esc(sale.asset)}</td><td>${sale.grossProceeds===null?statusBadge('Not available'):money(sale.grossProceeds)}</td><td>${fee}</td><td>${sale.netProceeds===null?statusBadge('Not available'):money(sale.netProceeds)}</td><td>${basis}</td><td>${gain}</td><td><span class="tag ${sale.complete?'':'pending'}">${status}</span></td></tr>`;
  },9):'<tr><td colspan="9" class="empty-state">No Sell transactions recorded. Only explicit Sell records count as disposals; withdrawals are treated as possible transfers.</td></tr>';
  const dispositionRows=dispositions.length?listRows(dispositions,item=>{
    const term=item.term===null?'Unclassified':item.term?'Long-term':'Short-term';
    const status=item.gain===null?'Needs price or basis review':'Estimate';
    return `<tr><td>${esc(item.match.date||'Unknown')}</td><td>${esc(item.sale.tx.date)}</td><td><b>${esc(item.sale.asset)}</b></td><td>${quantity(item.match.quantity)} ${esc(item.sale.asset)}</td><td>${term}</td><td>${item.proceeds===null?statusBadge('Not available'):money(item.proceeds)}</td><td>${item.match.basis===null?'Unknown':money(item.match.basis)}</td><td>${item.gain===null?'Incomplete':money(item.gain)}</td><td><span class="tag ${item.gain===null?'pending':''}">${status}</span></td></tr>`;
  },9):'<tr><td colspan="9" class="empty-state">No matched disposals for this tax year.</td></tr>';
  const incomeRows=income.length?listRows(income,item=>`<tr><td>${esc(item.tx.date)}</td><td><b>${esc(item.tx.asset)}</b></td><td>${quantity(item.tx.qty)} ${esc(item.tx.asset)}</td><td>${item.amount===null?statusBadge('Not available'):money(item.amount)}</td><td><span class="tag ${item.amount===null?'pending':''}">${item.amount===null?'Needs valuation':'Review classification'}</span></td></tr>`,5):'<tr><td colspan="5" class="empty-state">No Reward transactions recorded for this tax year.</td></tr>';
  const feeUnknown=sales.filter(sale=>sale.fee===null).length;
  const unreviewed=sales.filter(sale=>sale.tx.status!=='Reviewed').length;
  const warningParts=[];
  if(gas.length)warningParts.push(`Gas paid in coins: ${plural(gasDone.length,'fee')} worth ${money(gasSum(item=>item.value))} with a cost of ${money(gasSum(item=>item.costBasis))}, a ${gasGain<0?'loss':'gain'} of ${money(Math.abs(gasGain))}, included in the realized gain / loss.${gas.length>gasDone.length?` ${plural(gas.length-gasDone.length,'fee')} left out because the cost or price of the coins is not known.`:''}`);
  if(usProfile){
    warningParts.push('US federal estimate only. The CSV is a workpaper, not Form 8949, Schedule D, a tax return, or tax advice.');
    warningParts.push('Lots are separated by recorded account. Basis continuity is estimated only for matched same-hash wallet transfers with matching asset/event and near-equal quantity; transfer lot allocation follows acquisition order. Unmatched movements, exact-lot identification, and 1099-DA reconciliation still require review. Do not file this estimate as-is.');
    warningParts.push('Recorded Reward transactions are shown as ordinary-income candidates at their entered fair market value. Confirm the type, receipt date/time, USD valuation, and tax treatment; other income types are not automatically included.');
    warningParts.push('Network fees paid in coins are included as separate dispositions, added up per day, at their value that day. Gas on a purchase or sale is part of that purchase or sale instead. Confirm this treatment.');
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
    <div class="card"><div class="muted">${usProfile?'Disposals recorded': 'Disposals recorded'}</div><div class="metric">${sales.length}</div><div class="metric-note">${`${usProfile?`${selectedYear} tax year`:'Explicit Sell records'}${gasDone.length?` · plus ${plural(gasDone.length,'gas fee')}`:''}`}</div></div>
    <div class="card"><div class="muted">${usProfile?'Net proceeds':'Gross sale proceeds'}</div><div class="metric">${currencyReady?money(totalProceeds):'USD required'}</div><div class="metric-note">${esc(proceedsNote)}</div></div>
    <div class="card"><div class="muted">Known cost basis</div><div class="metric">${currencyReady?money(totalBasis):'USD required'}</div><div class="metric-note">${esc(basisNote)}</div></div>
    <div class="card"><div class="muted">Realized gain / loss</div><div class="metric">${currencyReady?(completeCount===sales.length?gainLabel:completeCount||gasDone.length?statusBadge(`Partial · ${gainLabel}`,'warning'):gainLabel):'USD required'}</div><div class="metric-note">${esc(gainNote)}</div></div>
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
  if(validation.valid)document.getElementById('confirmBackupRestore').onclick=async()=>{
    try{
      db=validation.candidate;repairRecordIds();
      await saveOrUndo();
      dialog.close();dialog.remove();render();
    }catch(error){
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
  save();WorkspaceStore.idle().then(()=>WorkspaceStore.forgetOld()).catch(showSaveError);render();
}
function walletProfileNetwork(wallet){
  return evmNetworks.find(item=>item.id===wallet.network)||({bitcoin:{name:'Bitcoin',nativeAsset:'BTC'},solana:{name:'Solana',nativeAsset:'SOL'}}[wallet.network]||null);
}
function walletProfileTransactions(wallet){
  if(isImportedWallet(wallet)){const keyOf=walletKeyFinder(),key=walletProfileKey(wallet);return db.transactions.filter(tx=>keyOf(tx)===key)}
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
  if(isImportedWallet(wallet)){const rows=walletProfileTransactions(wallet),token=String(wallet.token||'').toUpperCase();return{qty:walletHoldings(rows).find(item=>item.asset===token)?.qty||0,count:rows.length}}
  const token=String(wallet.token||'').trim().toUpperCase();
  const mint=String(wallet.tokenAddress||'').trim();
  const evm=evmNetworks.find(item=>item.id===wallet.network);
  if(evm){
    const balances=WalletSync.softwareBalances(db.transactions,wallet.address,evm.chainId);
    // A token wallet also counts records typed by hand, which have a symbol but no contract.
    const parts=mint?[mint.toLowerCase(),`symbol:${token}`]:token===evm.nativeAsset?['native']:[`symbol:${token}`],found=parts.map(key=>balances[key]).filter(Boolean);
    return{qty:found.reduce((sum,item)=>sum+item.qty,0),count:found.reduce((sum,item)=>sum+item.count,0)};
  }
  const matching=walletProfileTransactions(wallet).filter(tx=>{
    const rawAsset=String(tx.asset||'').trim(),asset=rawAsset.toUpperCase();
    if(wallet.network==='solana'&&mint)return rawAsset===`SPL:${mint}`||String(tx.tokenMint||'')===mint;
    if(asset!==token)return false;
    return true;
  });
  let qty=0;
  for(const tx of matching){
    const direction=flowDirection(tx);
    if(direction==='in')qty+=numeric(tx.qty);
    if(direction==='out')qty-=numeric(tx.qty);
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
    const added=key&&!isImportedWallet(wallet)&&walletProfileNetwork(wallet)?.chainId?await catchUpWallet(syncRecord(syncId(walletProfileNetwork(wallet).chainId,wallet.address)),key):[];
    const balance=await fetchWalletApiBalance(wallet,key);
    wallet.apiBalance=balance;
    wallet.apiBalanceCheckedAt=new Date().toISOString();
    save();
    resultElement.textContent=`${quantity(balance)} ${wallet.token}`;
    if(checkedAtElement)checkedAtElement.textContent=`Checked ${new Date(wallet.apiBalanceCheckedAt).toLocaleString()}`;
    if(statusElement)statusElement.textContent='';
    // New transactions change the software balance too, so the whole page is drawn again.
    if(added.length)render();
    return true;
  }catch(error){
    if(statusElement)statusElement.textContent=`Unavailable: ${error.message}`;
    else resultElement.textContent=`Unavailable: ${error.message}`;
    return false;
  }
}
async function checkAllWalletApiBalances(){
  const wallets=db.wallets.filter(wallet=>!isImportedWallet(wallet)),button=document.getElementById('refreshAllWalletBalances'),status=document.getElementById('overview-wallet-bulk-status');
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
    // The page may have been drawn again meanwhile.
    const currentButton=document.getElementById('refreshAllWalletBalances'),currentStatus=document.getElementById('overview-wallet-bulk-status');
    if(currentButton)currentButton.disabled=false;
    if(currentStatus)currentStatus.textContent=`Updated ${updated} of ${wallets.length} wallet balances.${failed?` ${failed} check${failed===1?'':'s'} failed.`:''}${skipped?` ${skipped} EVM check${skipped===1?'':'s'} skipped because no key was entered.`:''}`;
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
  if(!db.wallets.some(item=>walletProfileKey(item)===walletProfileKey(wallet)))db.walletSyncs=db.walletSyncs.filter(sync=>walletKeyCase(`${syncNetwork(sync)?.id}:${sync.address}`)!==walletProfileKey(wallet));
  save();render();
}
function removeWalletProfile(id){
  const wallet=db.wallets.find(item=>Number(item.id)===Number(id));
  if(!wallet)return;
  const transactionCount=walletProfileTransactions(wallet).length;
  document.querySelector('#walletDeleteDialog')?.remove();
  document.body.insertAdjacentHTML('beforeend',`<dialog id="walletDeleteDialog" aria-labelledby="walletDeleteTitle"><h2 id="walletDeleteTitle">Delete wallet?</h2><p>Choose whether to keep or delete the ${transactionCount} transaction${transactionCount===1?'':'s'} associated with <b>${esc(wallet.name)}</b>.</p><p class="small">Posted ledger entries for deleted transactions will be reversed for audit. If you keep the transactions, they stay in the wallet list without the name you gave the wallet.</p><div class="actions wallet-delete-actions"><button type="button" class="btn alt" id="cancelWalletDelete">Cancel</button><button type="button" class="btn alt" id="deleteWalletOnly">Delete wallet only</button><button type="button" class="btn warn" id="deleteWalletAndTransactions">Delete wallet and transactions</button></div></dialog>`);
  const dialog=document.getElementById('walletDeleteDialog');
  dialog.addEventListener('close',()=>dialog.remove());
  document.getElementById('cancelWalletDelete').onclick=()=>dialog.close();
  document.getElementById('deleteWalletOnly').onclick=()=>{dialog.close();deleteWalletProfileData(id,false)};
  document.getElementById('deleteWalletAndTransactions').onclick=()=>{dialog.close();deleteWalletProfileData(id,true)};
  dialog.showModal();
}
function pricing(){
  const missing=db.transactions.filter(tx=>!(Number(tx.price)>0));
  const priced=db.transactions.filter(tx=>Number(tx.price)>0);
  const holdings=dashboardHoldings();
  const rows=missing.length?listRows([...missing].sort((a,b)=>String(b.date).localeCompare(String(a.date))),tx=>`<tr><td>${esc(tx.date)}</td><td><b>${esc(tx.asset)}</b></td><td>${esc(tx.type)}</td><td>${quantity(tx.qty)} ${esc(tx.asset)}</td><td><span class="tag pending">Needs price</span></td><td><button class="btn alt" onclick="editTransaction(${Number(tx.id)})">Review</button></td></tr>`,6):'<tr><td colspan="6" class="empty-state">All transactions have recorded positive prices.</td></tr>';
  const liveRows=holdings.length?holdings.map(item=>{
    const record=marketPriceFor(item.id),value=record?money(record.price*item.qty):'Not fetched';
    const updated=record?.lastUpdatedAt?new Date(record.lastUpdatedAt).toLocaleString():'—';
    return `<tr><td><b>${esc(item.asset)}</b></td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${record?money(record.price):'—'}</td><td>${value}</td><td>${esc(record?.symbol||'—')}</td><td>${updated}</td></tr>`;
  }).join(''):'<tr><td colspan="6" class="empty-state">No estimated holdings to value yet.</td></tr>';
  const mappings=db.settings.binanceSymbols||{};
  const mappingText=Object.entries(mappings).map(([ticker,symbol])=>`${ticker}=${symbol}`).join('\n');
  shell('Pricing',`<div class="grid stats pricing-stats"><section class="card metric-card"><span class="metric-label">Priced transactions</span><strong class="metric">${priced.length}</strong><span class="metric-note">${db.settings.currency} reporting currency</span></section><section class="card metric-card"><span class="metric-label">Missing prices</span><strong class="metric">${missing.length}</strong><span class="metric-note">Require manual or historical review</span></section></div>
  <section class="card"><div class="head"><div><span class="section-eyebrow">MARKET VALUATION</span><h2>Live Binance prices</h2><p class="small">Refreshes current prices for estimated net holdings in ${esc(db.settings.currency)}.</p></div><button class="btn" onclick="fetchLivePrices()">Refresh live prices</button></div><p id="livePriceStatus" class="small" aria-live="polite"></p><div class="tablewrap"><table><thead><tr><th>ASSET</th><th>EST. QUANTITY</th><th>UNIT PRICE</th><th>EST. VALUE</th><th>BINANCE PAIR</th><th>UPDATED</th></tr></thead><tbody>${liveRows}</tbody></table></div><div class="notice">Binance public market-data endpoints do not require an API key. USD prices use USDT/USDC spot pairs (stablecoin-to-USD treated as 1); other reporting currencies use a direct pair or a USDT conversion pair when available. Live values are snapshots and may be unavailable for unsupported assets or pairs.</div></section>
  <section class="card section"><div class="section-heading"><div><span class="section-eyebrow">ASSET IDENTIFIERS</span><h2>Binance symbol mappings</h2><p class="small">Ticker symbols can be ambiguous. Map a transaction asset to its Binance base-asset symbol; Solana mint IDs can also be mapped once identified. A token this software does not know is never priced by its name: map its full contract address.</p></div></div><form id="binanceSymbolForm"><div class="field"><label for="binanceSymbols">One mapping per line: exact transaction ticker=BINANCE_SYMBOL</label><textarea id="binanceSymbols" rows="6" spellcheck="false">${esc(mappingText)}</textarea></div><button class="btn alt" type="submit">Save Binance mappings</button><span id="binanceSymbolStatus" class="small" aria-live="polite"></span></form><p class="small">Only map a token after confirming its contract matches the Binance-listed asset. Examples: <code>SPL:mint-address=TOKEN</code>, <code>0xcontract-address=TOKEN</code>. Mappings are stored in this browser.</p></section>
  <section class="card section"><div class="head"><div><h2>Unpriced transactions</h2><div class="small">Fetch Binance historical daily close prices or enter reviewed prices in Transactions.</div></div><button class="btn alt" onclick="fetchMissingPrices()">Fetch missing historical prices</button></div><p id="priceStatus" class="small" aria-live="polite"></p><div class="tablewrap"><table><thead><tr><th>DATE</th><th>ASSET</th><th>TYPE</th><th>QUANTITY</th><th>STATUS</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><div class="notice">Historical transaction prices use Binance daily candle closes (UTC). For fiat reporting currencies other than USD, the app uses a direct quote pair or converts through available USDT spot pairs. Missing pairs and out-of-history dates are reported; verify fetched values before accounting or tax use.</div></section>`);
  document.getElementById('binanceSymbolForm').onsubmit=e=>{e.preventDefault();saveBinanceSymbols()};
}
function assets(){
  const holdings=dashboardHoldings();
  const rows=holdings.length?holdings.map(item=>{const price=marketPriceFor(item.id);return `<tr><td><b>${esc(item.asset)}</b>${WalletSync.isListedId(item.id)?'':' <span class="tag pending" title="Its contract is not in the token directory. Check it before you trust it.">Not in directory</span>'}</td><td>${quantity(item.qty)} ${esc(item.asset)}</td><td>${esc(item.sources.join(', ')||'Manual / imported')}</td><td>${price?money(price.price*item.qty):'—'}</td><td><span class="tag">${item.activity} activity records</span></td></tr>`}).join(''):'<tr><td colspan="5" class="empty-state">No estimated balances from the current transaction history.</td></tr>';
  shell('Assets',`<section class="card"><div class="section-heading"><div><span class="section-eyebrow">PORTFOLIO ASSETS</span><h2>Holdings overview</h2><p class="small">Net units estimated from recorded inflows and outflows.</p></div><a class="subtle-link" href="pricing.html">Manage prices →</a></div><div class="tablewrap"><table><thead><tr><th>ASSET</th><th>EST. QUANTITY</th><th>SOURCE</th><th>CURRENT VALUE (${esc(db.settings.currency)})</th><th>ACTIVITY</th></tr></thead><tbody>${rows}</tbody></table></div><p class="chart-footnote">Current values use the last fetched Binance price. Transfers and unpriced history can make balances incomplete.</p></section>${tokenDirectoryHtml()}`);
  document.getElementById('tokenCheckForm').onsubmit=event=>{event.preventDefault();checkToken(document.getElementById('tokenCheck').value)};
}
/* ---------- Token directory (Assets page) ---------- */
const tokenNetworkName=chain=>chain==='solana'?'Solana':WalletSync.networkByChain(chain)?.name||'Network not given';
function tokenDirectoryHtml(){
  const fakes=new Map();
  for(const tx of db.transactions){
    if(!tx.tokenContract||tx.nft||!TxFlows.isFake(tx))continue;
    const contract=String(tx.tokenContract).toLowerCase(),chain=Number(tx.chainId||0),key=`${chain}:${contract}`;
    if(!fakes.has(key))fakes.set(key,{chain,contract,symbol:tx.tokenSymbolRaw||tx.asset,reasons:WalletSync.nameSignals(chain,tx.tokenSymbolRaw||tx.asset,tx.tokenName||''),count:0});
    fakes.get(key).count++;
  }
  const fakeRows=[...fakes.values()].map(item=>`<tr><td><b>${esc(item.symbol)}</b><small class="sync-meta" title="${esc(item.contract)}">${esc(shortAddress(item.contract))}</small></td><td>${esc(tokenNetworkName(item.chain))}</td><td>${esc(item.reasons.join('. ')||'Confirmed by you, or sent in transactions your wallet never signed')}</td><td>${item.count}</td><td><button type="button" class="link" onclick="trustToken(${item.chain},'${esc(item.contract)}')">Not fake</button></td></tr>`).join('');
  return `<section class="card section"><div class="section-heading"><div><h2>Token directory</h2><p class="small">Knows ${TokenList.count().toLocaleString('en-US')} token contracts on ${Object.keys(TokenList.SOURCES).length} networks and the 2,000 largest coins. Lists by CoinGecko and Uniswap, ${esc(TokenList.date())}.</p></div><button type="button" class="btn alt" id="updateTokens" onclick="updateTokenList()">Update list</button></div>
  <form id="tokenCheckForm" class="row"><input id="tokenCheck" autocomplete="off" spellcheck="false" aria-label="Coin symbol or contract address" placeholder="Check a coin or contract, e.g. LINK or 0x…"><button class="btn" type="submit">Check</button></form><div id="tokenCheckResult" class="small" aria-live="polite"></div>
  ${fakes.size?`<details class="cause-card"><summary><span><b>Left out as fake</b> <span class="tag">${fakes.size}</span></span><small>Not counted in any total. Press Not fake if one is real.</small></summary><div class="tablewrap"><table><thead><tr><th>TOKEN</th><th>NETWORK</th><th>WHY</th><th>RECORDS</th><th></th></tr></thead><tbody>${fakeRows}</tbody></table></div></details>`:''}</section>`;
}
function checkToken(text){
  const result=document.getElementById('tokenCheckResult'),{coins,tokens}=TokenList.search(text),words=String(text||'').trim();
  if(!words){result.textContent='';return}
  const isContract=/^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/i.test(words);
  const official=!isContract?[]:evmNetworks.filter(network=>WalletSync.isOfficialContract(network.chainId,words)&&!tokens.some(item=>Number(item.chain)===network.chainId)).map(network=>({chain:network.chainId,contract:words.toLowerCase(),symbol:WalletSync.assetId({tokenContract:words,chainId:network.chainId}),ticker:''}));
  const all=[...official,...tokens];
  if(!coins.length&&!all.length){result.innerHTML=`<p class="sync-message warn">${isContract?'This contract is <b>not in the directory</b>. It may be new, or fake. Check it on the block explorer before you trust it.':`No coin called <b>${esc(words)}</b> is in the directory.`}</p>`;return}
  const rows=all.slice(0,30).map(item=>`<tr><td><b>${esc(item.symbol)}</b></td><td>${esc(tokenNetworkName(item.chain))}</td><td><code>${esc(item.contract)}</code></td><td>${item.ticker?`Priced as ${esc(item.ticker)}`:'—'}</td></tr>`).join('');
  result.innerHTML=`${coins.length?`<p>${coins.map(coin=>`<b>${esc(coin.name)}</b> (${esc(coin.symbol)}), number ${coin.rank} by size${coin.traded?', priced by Binance':''}`).join('; ')}.</p>`:''}${rows?`<p>${isContract?'Known contract':`${plural(all.length,'known contract')}. Any other contract with this symbol is a different token`}:</p><div class="tablewrap"><table><thead><tr><th>TOKEN</th><th>NETWORK</th><th>CONTRACT</th><th>PRICE</th></tr></thead><tbody>${rows}</tbody></table></div>${all.length>30?`<p>Showing 30 of ${all.length}.</p>`:''}`:''}`;
}
// Downloads the public lists as they are. Nothing about the wallets or tokens in the books is sent.
async function updateTokenList(){
  const result=document.getElementById('tokenCheckResult'),button=document.getElementById('updateTokens');
  button.disabled=true;result.textContent='Downloading the latest token lists…';
  try{
    let date='';const before=TokenList.count();
    const chains=Object.fromEntries(await Promise.all(Object.entries(TokenList.SOURCES).map(async([chain,name])=>{
      const response=await fetch(`https://tokens.coingecko.com/${name}/all.json`);
      if(!response.ok)throw Error(`CoinGecko answered HTTP ${response.status}`);
      const list=await response.json();
      if(!Array.isArray(list.tokens)||!list.tokens.length)throw Error('CoinGecko sent an empty list');
      date=String(list.timestamp||'').slice(0,10);
      return[chain,TokenList.additions(chain,list.tokens)];
    })));
    db.tokenList={date:date||todayUtc(),chains};
    save();
    const added=TokenList.count()-before;render();
    document.getElementById('tokenCheckResult').textContent=`Token list updated. ${added>0?`${plural(added,'new token')} added.`:'No new tokens.'}`;
  }catch(error){result.textContent=`The list could not be updated: ${error.message}. The list you have keeps working.`;button.disabled=false}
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
  refreshFakes();
  ({transactions,accounts,reports,journal,tax,settings,wallets,pricing,assets,categories,'import-export':importExport,sync:walletSync}[page]||dashboard)();
  if(page==='index'&&location.hash){document.getElementById(location.hash.slice(1))?.scrollIntoView()}
}
// Chrome may show a stored copy of a page from before an update, which would look for the data in the old place.
// So the first page of a new version fetches all pages again, before any data is moved.
const APP_VERSION=new URL(document.currentScript.src).searchParams.get('v')||'';
async function refreshStoredPages(){
  if(localStorage.getItem('subledger-version')===APP_VERSION)return;
  try{
    const answers=await Promise.all(nav.map(([,,href])=>fetch(href,{cache:'reload'})));
    if(answers.every(answer=>answer.ok))localStorage.setItem('subledger-version',APP_VERSION);
  }catch{/* tried again on the next page */}
}
async function startApp(){
  const app=document.getElementById('app');
  shell((nav.find(([id])=>id===page)||nav[0])[1].replace(/^\S+ /,''),'<p class="app-loading" role="status">Opening your workspace…</p>',true);
  let stored;
  await refreshStoredPages();
  try{stored=await WorkspaceStore.load();db=readWorkspace(stored)}
  catch(error){app.innerHTML=`<p class="app-loading" role="alert">${esc(error.message)}</p>`;return}
  // Asks the browser not to clear the data when the disk runs low. It decides on its own.
  if(stored)navigator.storage?.persist?.().catch(()=>{});
  if(repairRecordIds())save();
  ensureAccountingSchema();
  playTabEntrance();
  render();
}
startApp();
