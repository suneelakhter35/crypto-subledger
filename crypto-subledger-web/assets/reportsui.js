// The Reports page: one report at a time, chosen from a dropdown, for one wallet or all.
// Every figure uses the same rules as the other pages (TxFlows): coins by contract, fake tokens and NFTs left out.
const REPORTS=[
  ['inventory','Inventory Report'],['balance-check','Balance Check Report'],['balance','Balance Report'],
  ['transactions','All Transaction Report'],['register','Register'],['ledger','Ledger summary']
];
const REPORT_PERIODS=[['all','All time'],['month','This month'],['last-month','Last month'],['year','This year'],['last-year','Last year'],['30d','Last 30 days'],['90d','Last 90 days'],['custom','Custom dates']];
const REPORT_VIEW_KEY='subledger-report-view';
const reportView=(()=>{
  const view={report:'inventory',coin:'',period:'all',from:'',to:''};
  try{Object.assign(view,JSON.parse(sessionStorage.getItem(REPORT_VIEW_KEY)||'{}'))}catch{/* start fresh */}
  if(!REPORTS.some(([id])=>id===view.report))view.report='inventory';
  if(view.period!=='custom')Object.assign(view,reportPeriod(view.period));
  return view;
})();
let reportResult=null;

function reportPeriod(period,today=new Date().toISOString().slice(0,10)){
  const year=Number(today.slice(0,4)),month=Number(today.slice(5,7)),day=(y,m,d)=>new Date(Date.UTC(y,m-1,d)).toISOString().slice(0,10);
  const daysAgo=count=>day(year,month,Number(today.slice(8,10))-count);
  return{month:{from:day(year,month,1),to:today},'last-month':{from:day(year,month-1,1),to:day(year,month,0)},year:{from:`${year}-01-01`,to:today},'last-year':{from:`${year-1}-01-01`,to:`${year-1}-12-31`},'30d':{from:daysAgo(30),to:today},'90d':{from:daysAgo(90),to:today}}[period]||{from:'',to:''};
}
function setReport(change){
  if(change.period&&change.period!=='custom')Object.assign(change,reportPeriod(change.period));
  else if('from' in change||'to' in change)change.period='custom';
  if(change.report&&change.report!==reportView.report)playEntrance('section-enter');
  Object.assign(reportView,change);
  sessionStorage.setItem(REPORT_VIEW_KEY,JSON.stringify(reportView));
  const focused=document.activeElement?.id;
  render();
  document.getElementById(focused)?.focus({preventScroll:true});
}
function reportCsv(filename,headers,rows){
  // Token names come from strangers: text a spreadsheet would run as a formula is marked as plain text.
  const safe=value=>{const text=String(value??'');return/^[=+\-@\t\r]/.test(text)&&!Number.isFinite(Number(text))?`'${text}`:text};
  const content=[headers,...rows].map(row=>row.map(value=>`"${safe(value).replace(/"/g,'""')}"`).join(',')).join('\r\n');
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob(['\ufeff',content],{type:'text/csv;charset=utf-8'}));
  link.download=filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function reportTrialBalance(){
  const ledger=new Map(db.accounts.map(account=>[String(account[0]),{code:String(account[0]),name:String(account[1]),type:String(account[2]),debit:0,credit:0}]));
  let postedCount=0;
  for(const entry of db.journalEntries||[]){
    // A reversed entry and its reversal cancel out, so both belong in the balance.
    if(['Posted','Reversed'].includes(entry.status)){
      if(entry.status==='Posted'&&!entry.isReversal)postedCount++;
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

/* ---------- What each report shows ---------- */
// A report returns: about (one sentence), facts [[name, text]], columns, rows, cells(row) as HTML, notes, and csv {headers, rows()}.
// A number column is named with a leading #.
const amount=(exact,asset='')=>{
  const text=String(exact),[whole,part]=text.split('.');
  return `<span title="${esc(text)}">${esc(whole.replace(/\B(?=(\d{3})+$)/g,','))}${part?`.${esc(part.length>8?part.slice(0,8)+'…':part)}`:''}</span>${asset?` ${esc(asset)}`:''}`;
};
const reportTone=value=>value>0?'positive-amount':value<0?'negative-amount':'';
const reportLabel=tx=>TxFlows.labelOf(tx)?.name||'Unlabelled';
const reportNumber=value=>value===null||value===undefined?'':Math.round(value*100)/100;

function inventoryReport({scope,wallet,keyOf,names}){
  const {to,coin}=reportView,until=db.transactions.filter(tx=>!to||String(tx.date||'')<=to),result=calculateTaxResults(until,gainMethod());
  if(!result.supported)return{about:'The saved cost method is not supported. Choose FIFO, LIFO or Average Cost in Settings.',facts:[],columns:['COIN'],rows:[],cells:()=>[]};
  const price=balancePriceFinder('',to),byCoin=new Map();
  const lots=result.lots.map(lot=>({...lot,key:lot.account==='__unassigned__'?keyOf(lot.tx):walletKeyCase(lot.account)})).filter(lot=>(!wallet||lot.key===wallet.key)&&(!coin||lot.asset===coin));
  for(const lot of lots){if(!byCoin.has(lot.asset))byCoin.set(lot.asset,[]);byCoin.get(lot.asset).push(lot)}
  const rows=TxFlows.holdings(scope.filter(tx=>!to||String(tx.date||'')<=to)).filter(item=>item.qty&&(!coin||item.id===coin)).map(item=>{
    const own=byCoin.get(item.id)||[],known=own.filter(lot=>lot.basis!==null),knownQty=known.reduce((sum,lot)=>sum+lot.qty,0),cost=known.reduce((sum,lot)=>sum+lot.basis,0);
    const lotQty=own.reduce((sum,lot)=>sum+lot.qty,0),even=Math.abs(lotQty-item.qty)<=Math.max(1e-8,Math.abs(item.qty)*1e-8);
    const found=price(item.id,'closing'),value=found?item.qty*found.price:null,complete=even&&Math.abs(knownQty-item.qty)<=Math.max(1e-8,item.qty*1e-8);
    const status=item.qty<0?'Below zero':!even?'Records missing':complete?'Complete':knownQty?'Cost partly known':'Cost not known';
    return{...item,cost,knownQty,average:knownQty?cost/knownQty:null,price:found,value,complete,gain:complete&&value!==null?value-cost:null,status};
  }).sort((a,b)=>(b.value??-1)-(a.value??-1)||a.asset.localeCompare(b.asset));
  const sum=pick=>rows.reduce((total,row)=>total+(pick(row)||0),0),noPrice=rows.filter(row=>row.value===null),noCost=rows.filter(row=>!row.complete),gains=rows.filter(row=>row.gain!==null);
  lots.sort((a,b)=>WalletSync.assetLabel(a.asset).localeCompare(WalletSync.assetLabel(b.asset))||String(a.date).localeCompare(String(b.date)));
  return{
    about:`Coins on hand at the end of ${to||'today'}, what they cost (${result.method}) and what they are worth.`,
    facts:[['Coins on hand',rows.length.toLocaleString('en-US')],['Known cost',money(sum(row=>row.cost))],['Market value',money(sum(row=>row.value))],['Unrealized gain / loss',gains.length?`${money(sum(row=>row.gain))}${gains.length<rows.length?' (partial)':''}`:rows.length?'Cost not known':money(0),gains.length?reportTone(sum(row=>row.gain)):'']],
    columns:['COIN','#QUANTITY ON HAND','#AVERAGE COST','#TOTAL COST','#MARKET PRICE','#MARKET VALUE','#UNREALIZED GAIN / LOSS','STATUS'],rows,
    cells:row=>[`<b>${esc(row.asset)}</b>`,amount(row.exact),row.average===null?'—':esc(reportPrice(row.average)),row.knownQty?`${money(row.cost)}${row.complete?'':`<small>for ${quantity(row.knownQty)}</small>`}`:'—',row.price?`${esc(reportPrice(row.price.price))}<small>${esc(row.price.date)}</small>`:'No price',row.value===null?'—':money(row.value),row.gain===null?'—':`<span class="${reportTone(row.gain)}">${money(row.gain)}</span>`,`<span class="tag ${row.complete?'':'pending'}">${row.status}</span>`],
    foot:['Total','','',money(sum(row=>row.cost)),'',money(sum(row=>row.value)),gains.length?money(sum(row=>row.gain)):'—',''],
    notes:[noPrice.length?`No price for ${reportNames(noPrice)}: not in the market value.`:'',noCost.length?`Cost is not fully known for ${reportNames(noCost)}, so these have no unrealized gain or loss. Label the incoming transactions as Buy or income, and give them a price.`:'',rows.some(row=>['Below zero','Records missing'].includes(row.status))?`"Below zero" or "Records missing" means more coins left than came in. ${belowZeroText}`:''],
    csv:{headers:['Coin','Contract or symbol','Quantity on hand','Quantity with known cost','Average cost','Total known cost','Market price','Price date','Market value','Unrealized gain or loss','Currency','Status'],rows:()=>rows.map(row=>[row.asset,row.id,row.exact,row.knownQty,row.average??'',reportNumber(row.cost),row.price?.price??'',row.price?.date??'',reportNumber(row.value),reportNumber(row.gain),db.settings.currency,row.status])},
    extra:lots.length?{title:`Lots on hand (${lots.length.toLocaleString('en-US')})`,columns:['RECEIVED','COIN','WALLET','RECEIVED AS','#QUANTITY LEFT','#UNIT COST','#COST'],rows:lots,
      cells:lot=>[esc(lot.date),`<b>${esc(WalletSync.assetLabel(lot.asset))}</b>`,esc(names(lot.key)),esc(lot.type),quantity(lot.qty),lot.basis===null?'Not known':esc(reportPrice(lot.basis/lot.qty)),lot.basis===null?'Not known':money(lot.basis)],
      csv:{headers:['Received','Coin','Contract or symbol','Wallet','Received as','Quantity left','Unit cost','Cost','Currency'],rows:()=>lots.map(lot=>[lot.date,WalletSync.assetLabel(lot.asset),lot.asset,names(lot.key),lot.type,lot.qty,lot.basis===null?'':lot.basis/lot.qty,lot.basis===null?'':reportNumber(lot.basis),db.settings.currency])}}:null
  };
}
// Small coin prices keep their digits: $0.0000123, not $0.00.
const reportPrice=value=>new Intl.NumberFormat('en-US',{style:'currency',currency:db.settings.currency,maximumSignificantDigits:Math.abs(value)<1?6:undefined}).format(value);
const reportNames=rows=>{const list=[...new Set(rows.map(row=>row.asset))];return `${list.slice(0,5).join(', ')}${list.length>5?` and ${(list.length-5).toLocaleString('en-US')} more`:''}`};

// Compares the saved records with the balances last read from the blockchain. Reading them happens in the wallet, where the API key is entered.
function balanceCheckReport({choices,wallet}){
  const records=db.transactions.filter(TxFlows.counts),rows=[];let imported=0;
  for(const choice of choices){
    if(wallet&&choice.key!==wallet.key)continue;
    if(choice.kind!=='wallet'){if(choice.kind==='imported')imported++;continue}
    const own=walletOfChoice(choice);if(!own)continue;
    const network=walletProfileNetwork(own),profiles=db.wallets.filter(item=>!isImportedWallet(item)&&walletProfileKey(item)===choice.key);
    const add=row=>rows.push({...row,key:choice.key,wallet:choice.name,network:network?.name||own.network});
    if(!isEvmWallet(own)){
      for(const profile of profiles.length?profiles:[own]){
        const snapshot=walletApiBalanceSnapshot(profile),software=walletSoftwareBalance(profile).qty,row=WalletSync.compareBalances({coin:{asset:profile.token,qty:software}},snapshot?{coin:{asset:profile.token,qty:snapshot.balance}}:{})[0];
        add({...row,id:profile.token,checkedAt:snapshot?.checkedAt||'',stale:Boolean(snapshot&&own.lastSyncedAt>snapshot.checkedAt)});
      }
      continue;
    }
    const sync=walletSyncOf(own),software=WalletSync.softwareBalances(records,own.address,network.chainId),chain={},checked={};
    if(!software.native)software.native={key:'native',asset:network.nativeAsset,contract:'',qty:0,exact:'0'};
    for(const [key,value] of Object.entries(sync?.onchain?.balances||{}))if(software[key]){chain[key]=value;checked[key]=sync.onchain.checkedAt}
    for(const profile of profiles){
      const snapshot=walletApiBalanceSnapshot(profile),key=String(profile.tokenAddress||'').toLowerCase()||'native';
      if(snapshot&&software[key]&&!(checked[key]>=snapshot.checkedAt)){chain[key]={asset:profile.token,qty:snapshot.balance};checked[key]=snapshot.checkedAt}
    }
    for(const row of WalletSync.compareBalances(software,chain))add({...row,id:row.key==='native'?network.nativeAsset:row.contract||row.asset,exact:software[row.key].exact,chainExact:chain[row.key]?.exact,checkedAt:checked[row.key]||'',stale:[sync?.lastSyncedAt,sync?.csvImportedAt].some(date=>date&&checked[row.key]&&date>checked[row.key])});
  }
  const shown=rows.filter(row=>!reportView.coin||row.id===reportView.coin);
  for(const row of shown){row.state=row.status==='match'?'Matches':row.stale&&row.status==='difference'?'Check again':row.status==='difference'?'Difference':row.status==='error'?'Could not be read':'Not checked'}
  const order=['Difference','Check again','Could not be read','Not checked','Matches'];
  shown.sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state));
  const count=state=>shown.filter(row=>row.state===state).length,differences=count('Difference'),open=shown.length-count('Matches')-differences;
  return{
    about:'Compares the balances in this software with the balances last read from the blockchain. Dates do not apply here.',noDates:true,
    facts:[['Checked balances',(count('Matches')+differences).toLocaleString('en-US')],['Match',count('Matches').toLocaleString('en-US'),count('Matches')?'positive-amount':''],['Differences',differences.toLocaleString('en-US'),differences?'negative-amount':''],['Still to check',open.toLocaleString('en-US')]],
    columns:['WALLET','COIN','#IN THIS SOFTWARE','#ON THE BLOCKCHAIN','#DIFFERENCE','LAST CHECK','STATUS',''],rows:shown,
    cells:row=>[`${esc(row.wallet)}<small>${esc(row.network)}</small>`,`<b>${esc(row.asset)}</b>`,amount(row.exact??plainNumber(row.software)),row.onchain===null?'—':amount(row.chainExact??plainNumber(row.onchain)),row.difference===null?'—':`<span class="${row.state==='Matches'?'':'negative-amount'}">${amount(row.state==='Matches'?'0':row.differenceExact||plainNumber(row.difference))}</span>`,row.checkedAt?esc(new Date(row.checkedAt).toLocaleString()):'Never',`<span class="tag ${row.state==='Matches'?'':'pending'}" title="${esc(row.error||'')}">${row.state}</span>`,`<button type="button" class="btn alt" onclick="openWallet(${esc(JSON.stringify(row.key))})">Open wallet</button>`],
    empty:'No blockchain wallets here yet.',
    notes:[open?'To read a balance from the blockchain, open the wallet and check its balances there.':'',count('Check again')?'"Check again" means transactions were added after the last check.':'',differences?'For a difference, open the wallet, sync again, then use Find causes in step 3.':'',imported?`${plural(imported,'imported wallet')} ${imported===1?'has':'have'} no blockchain balance and ${imported===1?'is':'are'} not listed.`:''],
    csv:{headers:['Wallet','Network','Address','Coin','Contract or symbol','In this software','On the blockchain','Difference','Last check','Status'],rows:()=>shown.map(row=>[row.wallet,row.network,row.key.slice(row.key.indexOf(':')+1),row.asset,row.id,row.exact??plainNumber(row.software),row.onchain===null?'':row.chainExact??plainNumber(row.onchain),row.difference===null?'':row.differenceExact||plainNumber(row.difference),row.checkedAt,row.state])}
  };
}
const plainNumber=value=>{const text=Number(value).toFixed(12);return text.replace(/\.?0+$/,'')||'0'};

function balanceReport({choices,wallet,groups}){
  const {from,to,coin}=reportView,finder=balancePriceFinder(from,to),cache=new Map(),rows=[];
  const price=(id,side)=>{const key=`${side}|${id}`;if(!cache.has(key))cache.set(key,finder(id,side));return cache.get(key)};
  for(const choice of choices){
    if(wallet&&choice.key!==wallet.key)continue;
    const summary=TxFlows.summarize(groups.get(choice.key)||[],{from,to,asset:coin,unitPrice:()=>null,feePrice:()=>null,balancePrice:price});
    for(const item of summary.coins)rows.push({...item,wallet:choice.name,openingValue:item.opening?item.openingPrice?item.opening*item.openingPrice.price:null:0,closingValue:item.closing?item.closingPrice?item.closing*item.closingPrice.price:null:0});
  }
  const sum=key=>rows.reduce((total,row)=>total+(row[key]||0),0),noPrice=rows.filter(row=>row.openingValue===null||row.closingValue===null),below=rows.filter(row=>row.closing<0);
  return{
    about:`Opening balance, movements and closing balance of every coin in every wallet, ${reportDates()}.`,
    facts:[['Opening balance',money(sum('openingValue'))],['Closing balance',money(sum('closingValue'))],['Change in value',money(sum('closingValue')-sum('openingValue')),reportTone(sum('closingValue')-sum('openingValue'))],['Balances',rows.length.toLocaleString('en-US')]],
    columns:['WALLET','COIN','#OPENING','#IN','#OUT','#FEES','#CLOSING','#PRICE','#CLOSING VALUE'],rows,
    cells:row=>[esc(row.wallet),`<b>${esc(row.asset)}</b>`,amount(row.exact.opening),amount(row.exact.in),amount(row.exact.out),amount(row.exact.fee),`<b class="${row.closing<0?'negative-amount':''}">${amount(row.exact.closing)}</b>`,row.closingPrice?`${esc(reportPrice(row.closingPrice.price))}<small>${esc(row.closingPrice.date)}</small>`:row.closing?'No price':'—',row.closingValue===null?'—':money(row.closingValue)],
    foot:['Total','','','','','','','',money(sum('closingValue'))],
    notes:[from?'':'Choose a From date to see an opening balance.',noPrice.length?`No price for ${reportNames(noPrice)}: not in the totals.`:'',below.length?`${reportNames(below)} below zero. ${belowZeroText}`:''],
    csv:{headers:['Wallet','Coin','Contract or symbol','Opening','In','Out','Fees','Closing','Closing price','Price date','Opening value','Closing value','Currency','From','To'],rows:()=>rows.map(row=>[row.wallet,row.asset,row.id,row.exact.opening,row.exact.in,row.exact.out,row.exact.fee,row.exact.closing,row.closingPrice?.price??'',row.closingPrice?.date??'',reportNumber(row.openingValue),reportNumber(row.closingValue),db.settings.currency,from,to])}
  };
}

function transactionsReport({scope,keyOf,names}){
  const {from,to,coin}=reportView,rows=TxFlows.chronological(scope.filter(tx=>(!from||String(tx.date||'')>=from)&&(!to||String(tx.date||'')<=to)&&(!coin||WalletSync.assetId(tx)===coin))).reverse();
  let received=0,sent=0,noPrice=0,fake=0;
  for(const tx of rows){
    if(TxFlows.isFake(tx)){fake++;continue}
    if(!TxFlows.counts(tx))continue;
    const side=TxFlows.sideOf(tx),value=transactionPrice(tx);
    if(!side)continue;if(value===null)noPrice++;else if(side==='in')received+=value;else sent+=value;
  }
  return{
    about:`Every saved transaction, newest first, ${reportDates()}.`,
    facts:[['Transactions',rows.length.toLocaleString('en-US')],['Value received',money(received)],['Value sent',money(sent)],['Without a price',noPrice.toLocaleString('en-US')]],
    columns:['DATE','WALLET','TYPE','LABEL','COIN','#QUANTITY','#VALUE','#FEE','FROM / TO','TRANSACTION ID','REVIEW'],rows,
    cells:tx=>{const value=transactionPrice(tx),side=TxFlows.sideOf(tx);return[reportTime(tx),esc(names(keyOf(tx))),esc(tx.type),esc(reportLabel(tx)),`<b>${esc(WalletSync.assetLabel(WalletSync.assetId(tx)))}</b>${TxFlows.isFake(tx)?` <span class="tag pending">${tx.spam?'Fake':'Likely fake'}</span>`:''}`,`<span class="${reportTone(side==='in'?1:side==='out'?-1:0)}">${side==='out'?'−':side==='in'?'+':''}${amount(reportQuantity(tx))}</span>`,value===null?'—':money(value),Number(tx.fee)>0?esc(feeDisplay(tx)):'—',reportOther(tx),reportHash(tx),`<span class="tag ${tx.status==='Reviewed'?'':'pending'}">${esc(tx.status||'Needs review')}</span>`]},
    notes:[fake?`${plural(fake,'transaction')} of fake tokens ${fake===1?'is':'are'} listed but not counted in the values.`:'',noPrice?`${plural(noPrice,'transaction')} without a price ${noPrice===1?'is':'are'} not in the values.`:''],
    csv:{headers:['Date','Time (UTC)','Wallet','Network','Type','Label','Category','Coin','Contract or symbol','Quantity','Unit price','Price currency','Value','Fee','Fee asset/currency','From address','To address','Blockchain transaction','Review status','Accounting status','Reconciled','Fake token','Notes','Transaction number'],
      rows:()=>rows.map(tx=>[tx.date,tx.time||'',names(keyOf(tx)),tx.network||'',tx.type,reportLabel(tx),transactionCategory(tx),WalletSync.assetLabel(WalletSync.assetId(tx)),WalletSync.assetId(tx),reportQuantity(tx),Number(tx.price)>0?tx.price:'',transactionCurrency(tx),reportNumber(transactionPrice(tx)),Number(tx.fee)>0?plainFee(tx):'',Number(tx.fee)>0?tx.feeAsset||tx.feeCurrency||tx.priceCurrency||db.settings.currency:'',tx.from||'',tx.to||'',tx.txHash||'',tx.status||'Needs review',journalStatus(tx),tx.reconciled?'Yes':'No',TxFlows.isFake(tx)?tx.spam?'Yes':'Likely':'No',tx.notes||'',tx.id])}
  };
}
const reportQuantity=tx=>WalletSync.unitsText(WalletSync.qtyUnits(tx));
const plainFee=tx=>WalletSync.unitsText(WalletSync.feeUnits(tx));
const reportTime=tx=>{const time=Date.parse(tx.time);return `${esc(tx.date)}${Number.isFinite(time)?`<small>${new Date(time).toISOString().slice(11,16)} UTC</small>`:''}`};
const reportOther=tx=>{const side=TxFlows.sideOf(tx),other=side==='in'?tx.from:side==='out'?tx.to:'';return other?`<span title="${esc(other)}">${side==='in'?'from':'to'} ${esc(shortAddress(other))}</span>`:'—'};
const reportHash=tx=>tx.txHash?`<span title="${esc(tx.txHash)}">${esc(shortAddress(tx.txHash))}</span>`:'—';

function registerReport({scope,wallet,keyOf,names}){
  const {from,to,coin}=reportView,result=TxFlows.register(scope,{from,to,asset:coin}),one=coin?WalletSync.assetLabel(coin):'';
  const start=result.opening.filter(item=>item.exact!=='0').map(item=>({start:true,id:item.id,asset:item.asset,balance:item.exact})),rows=[...start,...result.lines];
  const find=list=>list.find(item=>item.id===coin)?.exact||'0',total=side=>WalletSync.unitsText(result.lines.reduce((sum,line)=>sum+(line[side]?WalletSync.toUnits(line[side]):0n),0n));
  const what=line=>line.kind==='fee'?'Network fee':line.tx.type==='Fee'?'Network fee':reportLabel(line.tx)==='Unlabelled'?line.tx.type:reportLabel(line.tx);
  const value=line=>{if(line.kind==='fee')return transactionFeeValue(line.tx);return transactionPrice(line.tx)};
  return{
    about:`Every movement, oldest first, with the balance after it, ${reportDates()}. ${coin?'':'The balance is that of the coin on the line. Choose a coin for a single running balance.'}`,
    facts:coin?[['Opening balance',`${amount(find(result.opening),one)}`],['In',amount(total('in'),one),'positive-amount'],['Out and fees',amount(total('out'),one),'negative-amount'],['Closing balance',amount(find(result.closing),one)]]
      :[['Lines',result.lines.length.toLocaleString('en-US')],['Coins',new Set(rows.map(row=>row.id)).size.toLocaleString('en-US')]],
    columns:['DATE','DESCRIPTION','WALLET','COIN','#IN','#OUT','#BALANCE','#VALUE','FROM / TO','TRANSACTION ID'],rows,
    cells:line=>{
      if(line.start)return[esc(from),'<b>Opening balance</b>','',`<b>${esc(line.asset)}</b>`,'','',`<b>${amount(line.balance)}</b>`,'','',''];
      const worth=value(line);
      return[reportTime(line.tx),esc(what(line)),esc(names(keyOf(line.tx))),`<b>${esc(line.asset)}</b>`,line.in?`<span class="positive-amount">${amount(line.in)}</span>`:'',line.out?`<span class="negative-amount">${amount(line.out)}</span>`:'',`<b class="${line.balance.startsWith('-')?'negative-amount':''}">${amount(line.balance)}</b>`,worth===null?'—':money(worth),line.kind==='fee'?'—':reportOther(line.tx),reportHash(line.tx)];
    },
    notes:[wallet?'':'Balances are for all wallets together. Choose a wallet to see its own register.',result.skipped?`${plural(result.skipped,'transaction')} booked as Transfer without a direction ${result.skipped===1?'does':'do'} not change a balance and ${result.skipped===1?'is':'are'} not listed.`:'',result.closing.some(item=>item.exact.startsWith('-'))?`A balance is below zero. ${belowZeroText}`:''],
    csv:{headers:['Date','Time (UTC)','Description','Wallet','Coin','Contract or symbol','In','Out','Balance','Value','Currency','From address','To address','Blockchain transaction','Transaction number'],rows:()=>rows.map(line=>line.start?[from,'','Opening balance','',line.asset,line.id,'','',line.balance,'',db.settings.currency,'','','','']:[line.tx.date,line.tx.time||'',what(line),names(keyOf(line.tx)),line.asset,line.id,line.in,line.out,line.balance,reportNumber(value(line)),db.settings.currency,line.tx.from||'',line.tx.to||'',line.tx.txHash||'',line.tx.id])}
  };
}

function ledgerReport(){
  const trial=reportTrialBalance(),tax=calculateTaxResults(db.transactions,gainMethod()),real=db.transactions.filter(TxFlows.counts);
  const rewards=real.filter(tx=>tx.type==='Reward').reduce((sum,tx)=>sum+(transactionPrice(tx)||0),0),fees=real.filter(tx=>Number(tx.fee)>0).reduce((sum,tx)=>sum+(transactionFeeValue(tx)||0),0);
  return{
    about:'Trial balance of the posted journal entries, for the whole workspace and all dates.',noDates:true,noScope:true,
    facts:[['Trial balance',trial.postedCount?trial.balanced?'Balanced':'Out of balance':'No postings'],['Income received',money(rewards)],['Fees',money(fees)],['Realized gain / loss',`${money(tax.realizedGain)}${tax.completeCount<tax.sales.length||tax.gasOpen?' (partial)':''}`,reportTone(tax.realizedGain)]],
    columns:['CODE','ACCOUNT','TYPE','#DEBIT BALANCE','#CREDIT BALANCE'],rows:trial.rows,
    cells:account=>[esc(account.code),esc(account.name),esc(account.type),money(account.debitBalance),money(account.creditBalance)],
    foot:['Total','','',money(trial.debit),money(trial.credit)],empty:'No journal entries have been posted yet.',
    notes:[tax.gasOpen?`${plural(tax.gasOpen,'gas fee')} ${tax.gasOpen===1?'is':'are'} not in the gain: the cost or price of the coins is not known yet.`:'',...tax.sales.length>tax.completeCount?[`${plural(tax.sales.length-tax.completeCount,'sale')} cannot be calculated yet and ${tax.sales.length-tax.completeCount===1?'is':'are'} not in the gain.`]:[]],
    csv:{headers:['Account code','Account name','Account type','Debit balance','Credit balance','Currency'],rows:()=>trial.rows.map(account=>[account.code,account.name,account.type,moneyRound(account.debitBalance),moneyRound(account.creditBalance),db.settings.currency])}
  };
}

/* ---------- The page ---------- */
function reportDates(){const {from,to}=reportView;return from&&to?`${from} to ${to}`:from?`from ${from}`:to?`until ${to}`:'all dates'}
function reportTableHtml({columns,cells,foot,empty},rows){
  const number=columns.map(name=>name.startsWith('#')),cell=(html,index,tag='td')=>`<${tag}${number[index]?' class="number"':''}>${html}</${tag}>`;
  return `<div class="tablewrap"><table class="report-table"><thead><tr>${columns.map((name,index)=>cell(name.replace('#',''),index,'th')).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${cells(row).map((html,index)=>cell(html,index)).join('')}</tr>`).join('')||`<tr><td colspan="${columns.length}" class="empty-state">${empty||'Nothing to show for this choice.'}</td></tr>`}</tbody>${foot&&rows.length?`<tfoot><tr>${foot.map((html,index)=>cell(html,index,'th')).join('')}</tr></tfoot>`:''}</table></div>`;
}
function exportReport(extra=false){
  const part=extra?reportResult.extra:reportResult;
  reportCsv(`apna-${reportView.report}${extra?'-lots':''}-${new Date().toISOString().slice(0,10)}.csv`,part.csv.headers,part.csv.rows());
}
function reports(){
  const choices=walletChoices(),keyOf=walletKeyFinder(),view=reportView,name=REPORTS.find(([id])=>id===view.report)[1];
  const labels=new Map(choices.map(choice=>[choice.key,choice.name])),groups=new Map();
  for(const tx of db.transactions){const key=keyOf(tx);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(tx)}
  const wallet=chosenWallet(choices),scope=wallet?groups.get(wallet.key)||[]:db.transactions;
  const coins=[...new Set(scope.filter(TxFlows.counts).flatMap(tx=>[WalletSync.assetId(tx),TxFlows.separateFee(tx)?String(tx.feeAsset).trim().toUpperCase():'']).filter(Boolean))].map(id=>[id,WalletSync.assetLabel(id)]).sort((a,b)=>a[1].localeCompare(b[1]));
  if(view.coin&&!coins.some(([id])=>id===view.coin))view.coin='';
  const wrong=view.from&&view.to&&view.from>view.to;
  const context={choices,wallet,scope,groups,keyOf,names:key=>labels.get(key)||'—'};
  reportResult={inventory:inventoryReport,'balance-check':balanceCheckReport,balance:balanceReport,transactions:transactionsReport,register:registerReport,ledger:ledgerReport}[view.report](context);
  const result=reportResult,option=(value,text,selected)=>`<option value="${esc(value)}" ${selected?'selected':''}>${esc(text)}</option>`;
  const off=result.noScope?'disabled':'',noDates=result.noDates?'disabled':'',onlyEnd=view.report==='inventory';
  const prices=['inventory','balance'].includes(view.report);
  shell('Reports',`<section class="report-bar">
    <label class="report-pick">Report<select id="reportPicker" onchange="setReport({report:this.value})">${REPORTS.map(([id,text])=>option(id,text,id===view.report)).join('')}</select></label>
    <label>Wallet<select id="reportWallet" ${off} onchange="chooseReportWallet(this.value)">${option('','All wallets',!wallet)}${choices.map(choice=>option(choice.key,`${choice.name} · ${choice.detail.split(' · ')[0]}`,choice===wallet)).join('')}</select></label>
    <label>Coin<select id="reportCoin" ${off} onchange="setReport({coin:this.value})">${option('','All coins',!view.coin)}${coins.map(([id,text])=>option(id,text,id===view.coin)).join('')}</select></label>
    <label>Period<select id="reportPeriod" ${noDates} onchange="setReport({period:this.value})">${REPORT_PERIODS.map(([id,text])=>option(id,text,id===view.period)).join('')}</select></label>
    ${onlyEnd?'':`<label>From<input id="reportFrom" type="date" ${noDates} value="${esc(view.from)}" onchange="setReport({from:this.value})"></label>`}
    <label>${onlyEnd?'At the end of':'To'}<input id="reportTo" type="date" ${noDates} value="${esc(view.to)}" onchange="setReport({to:this.value})"></label>
  </section>
  <section class="card" id="report"><div class="section-heading"><div><h2>${esc(name)}</h2><p class="small">${esc(result.noScope?'Whole workspace':wallet?wallet.name:'All wallets')}${view.coin&&!result.noScope?` · ${esc(WalletSync.assetLabel(view.coin))}`:''} · ${esc(db.settings.org)}. ${esc(result.about)}</p></div>
    <div class="row report-actions">${prices?'<button type="button" class="btn alt" id="flowPricesButton" onclick="updateReportPrices()">Update prices</button>':''}<button type="button" class="btn alt" onclick="print()">Print</button><button type="button" class="btn" onclick="exportReport()" ${result.csv&&result.rows.length?'':'disabled'}>Export CSV</button></div></div>
    ${wrong?'<p class="sync-message error" role="alert">The From date is after the To date.</p>':''}
    ${result.facts.length?`<div class="flow-chips report-facts">${result.facts.map(([label,text,tone=''])=>`<div class="flow-chip"><span>${label}</span><b class="${tone}">${text}</b></div>`).join('')}</div>`:''}
    <p class="small" id="flowPricesStatus" aria-live="polite"></p>
    <div id="reportTable"></div>
    ${(result.notes||[]).filter(Boolean).map(note=>`<p class="small">${esc(note)}</p>`).join('')}
    ${result.extra?`<details class="flow-summary" id="reportExtra"><summary>${esc(result.extra.title)}</summary><div class="row report-actions"><button type="button" class="btn alt" onclick="exportReport(true)">Export lots CSV</button></div><div id="reportExtraTable"></div></details>`:''}
    ${view.report==='ledger'?'<p class="report-actions"><a class="btn alt" href="journal.html">Open General Ledger</a> <a class="btn alt" href="tax.html">Open Crypto Tax</a></p>':''}
  </section>
  <p class="small">Reports are calculated from your saved records and prices. Check them before using them for accounting or tax.</p>`);
  const key=JSON.stringify([view,wallet?.key]);
  pagedRows(document.getElementById('reportTable'),result.rows,{key,draw:rows=>reportTableHtml(result,rows)});
  if(result.extra)document.getElementById('reportExtra').ontoggle=()=>pagedRows(document.getElementById('reportExtraTable'),result.extra.rows,{key,draw:rows=>reportTableHtml(result.extra,rows)});
}
function chooseReportWallet(key){
  if(key)sessionStorage.setItem(WALLET_VIEW_KEY,key);else sessionStorage.removeItem(WALLET_VIEW_KEY);
  setReport({});
}
// Uses the same price update as the balance bar on Wallets and Transactions.
async function updateReportPrices(){
  const choices=walletChoices(),wallet=chosenWallet(choices),{from,to,coin}=reportView;
  Object.assign(flowView,{name:wallet?.name||'All wallets',rows:transactionsOfWallet(db.transactions,wallet),from:reportView.report==='inventory'?'':from,to,asset:coin,sync:null,refresh:()=>{render()}});
  await updateFlowPrices();
}
