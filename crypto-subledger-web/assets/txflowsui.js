// Transaction labels, the balance bar above a transaction list, and the Gain / loss panel.
// Both the Transactions page and an opened wallet use these; app.js calls them.
const flowView={name:'',rows:[],from:'',to:'',asset:'',refresh:null};
const dayBefore=date=>new Date(Date.parse(`${date}T00:00:00Z`)-864e5).toISOString().slice(0,10);
const todayUtc=()=>new Date().toISOString().slice(0,10);
const coinPriceKey=(asset,date)=>`${String(asset).toUpperCase()}|${date}|${db.settings.currency}`;
const recordedUnitPrice=tx=>transactionPrice(tx)===null?null:Number(tx.price);

/* ---------- Labels ---------- */
function labelCell(tx){
  const label=TxFlows.labelOf(tx),options=TxFlows.labelsFor(tx);
  if(!options.length)return`<span class="small">${esc(label?.name||'—')}</span>`;
  return`<select id="label-${Number(tx.id)}" class="label-select${label?'':' unlabelled'}" aria-label="Label of ${esc(tx.date)} ${esc(tx.asset)} ${esc(tx.type)}" onchange="labelOneTransaction(${Number(tx.id)},this.value)"><option value="" ${label?'':'selected'}>Unlabelled</option>${options.map(item=>`<option value="${item.id}" ${item.id===label?.id?'selected':''}>${esc(item.name)}</option>`).join('')}</select>`;
}
function bulkLabelOptions(){
  const group=(name,side)=>`<optgroup label="${name}">${TxFlows.LABELS.filter(label=>label.side===side&&!label.id.startsWith('transfer')).map(label=>`<option value="${label.id}">${esc(label.name)}</option>`).join('')}</optgroup>`;
  return`<option value="none" selected>Choose a label</option>${group('Coins in','in')}${group('Coins out','out')}<optgroup label="Both"><option value="transfer">Transfer (own wallets)</option><option value="">Remove label</option></optgroup>`;
}
// Applies one label to many transactions. Posted journals are reversed and booked again under the new label.
function applyLabel(rows,id){
  const changed=[];let skipped=0;
  for(const tx of rows){
    const change=TxFlows.labelChange(tx,id);
    if(!change){skipped++;continue}
    if(change.type!==tx.type||change.label!==(tx.label||''))changed.push([tx,change]);
  }
  for(const [tx,change] of changed){
    reverseJournalEntries(tx,'Label changed');
    tx.type=change.type;tx.category=change.category;
    if(change.label)tx.label=change.label;else delete tx.label;
  }
  if(changed.length){
    // A new Buy or income label can complete the cost of sales that were waiting for it.
    const assets=new Set(changed.map(([tx])=>String(tx.asset||'').toUpperCase())),touched=new Set(changed.map(([tx])=>tx));
    const tax=calculateTaxResults(db.transactions,db.settings.method,{cashFeesOnly:true});
    for(const tx of db.transactions)if(touched.has(tx)||(tx.type==='Sell'&&assets.has(String(tx.asset||'').toUpperCase())&&!activeJournalEntry(tx.id)))postTransaction(tx,tax);
    save();
  }
  return{changed:changed.length,skipped,same:rows.length-changed.length-skipped};
}
function labelMessage(result){
  return`${plural(result.changed,'transaction')} labelled.${result.same?` ${result.same} already had it.`:''}${result.skipped?` ${result.skipped} skipped: the label does not fit the direction (coins in or out).`:''}`;
}
function labelOneTransaction(id,label){
  const tx=db.transactions.find(item=>Number(item.id)===Number(id));if(!tx)return;
  applyLabel([tx],label);
  flowView.refresh?flowView.refresh():render();
  document.getElementById(`label-${Number(id)}`)?.focus({preventScroll:true});
}
// Replaces a table without losing the place the user scrolled to.
function replaceTable(element,html){
  const old=element.querySelector('.tablewrap'),left=old?.scrollLeft||0,top=old?.scrollTop||0;
  element.innerHTML=html;
  const fresh=element.querySelector('.tablewrap');
  if(fresh){fresh.scrollLeft=left;fresh.scrollTop=top}
}
// Tick boxes and bulk labels for the opened wallet's list.
function labelToolbarHtml(){
  return`<div class="transaction-bulk-toolbar" role="group" aria-label="Label transactions in bulk"><label class="transaction-select-all"><input id="labelSelectAll" type="checkbox">Select all shown</label><span id="labelCount" class="small" aria-live="polite">0 selected</span><select id="labelBulk" aria-label="Label for the selected transactions">${bulkLabelOptions()}</select><button id="labelApply" class="btn" type="button" disabled>Apply label</button><span id="labelStatus" class="small transaction-selection-status" aria-live="polite"></span></div>`;
}
function labelSelection(tableId){
  const selected=new Set(),field=name=>document.getElementById(name);let shown=[],refresh=()=>{};
  const controls=()=>{
    const all=shown.length>0&&shown.every(tx=>selected.has(tx));
    field('labelSelectAll').checked=all;field('labelSelectAll').indeterminate=!all&&selected.size>0;field('labelSelectAll').disabled=!shown.length;
    field('labelCount').textContent=`${selected.size} selected`;
    field('labelApply').disabled=!selected.size||field('labelBulk').value==='none';
  };
  const ticks=()=>document.querySelectorAll(`#${tableId} .transaction-select`).forEach(input=>{input.checked=selected.has(db.transactions[Number(input.dataset.transactionIndex)])});
  field(tableId).addEventListener('change',event=>{
    const input=event.target.closest('.transaction-select');if(!input)return;
    const tx=db.transactions[Number(input.dataset.transactionIndex)];
    if(input.checked)selected.add(tx);else selected.delete(tx);
    controls();
  });
  field('labelSelectAll').addEventListener('change',event=>{selected.clear();if(event.currentTarget.checked)shown.forEach(tx=>selected.add(tx));ticks();controls()});
  field('labelBulk').addEventListener('change',controls);
  field('labelApply').addEventListener('click',()=>{const result=applyLabel([...selected],field('labelBulk').value);selected.clear();refresh();field('labelStatus').textContent=labelMessage(result)});
  return{show(rows){shown=rows;const visible=new Set(rows);for(const tx of selected)if(!visible.has(tx))selected.delete(tx);ticks();controls()},onChange(callback){refresh=callback}};
}

/* ---------- Opening balance, closing balance, net cash flow ---------- */
// The coin price on a day: the exact day when it was fetched, else the last price recorded before it.
function balancePriceFinder(from,to){
  const recorded=new Map();
  for(const tx of db.transactions){
    if(tx.spam||tx.nft||recordedUnitPrice(tx)===null)continue;
    const asset=String(tx.asset||'').toUpperCase();
    if(!recorded.has(asset))recorded.set(asset,[]);
    recorded.get(asset).push({date:String(tx.date||''),price:Number(tx.price)});
  }
  const today=todayUtc();
  return(asset,side)=>{
    const date=side==='opening'?dayBefore(from):to&&to<today?to:today;
    if(db.settings.currency==='USD'&&['USD','USDT'].includes(asset))return{price:1,date};
    const exact=Number(db.coinPrices?.[coinPriceKey(asset,date)]);
    if(exact>0)return{price:exact,date};
    const market=date===today?marketPriceFor(asset):null;
    let best=null;
    for(const item of recorded.get(asset)||[])if(item.date<=date&&(!best||item.date>=best.date))best=item;
    if(market){const updated=String(market.lastUpdatedAt||'').slice(0,10);if(!best||updated>=best.date)return{price:Number(market.price),date:updated||date}}
    return best;
  };
}
function flowSummary(view=flowView){
  return TxFlows.summarize(view.rows,{from:view.from,to:view.to,asset:view.asset,unitPrice:recordedUnitPrice,
    feePrice:tx=>{const value=transactionFeeValue(tx);return value===null?null:value/Number(tx.fee)},
    balancePrice:balancePriceFinder(view.from,view.to)});
}
const balanceText=side=>side.missing.length&&!side.total?'No price':money(side.total);
function periodText(view=flowView){return view.from&&view.to?`${view.from} to ${view.to}`:view.from?`from ${view.from}`:view.to?`until ${view.to}`:'all dates'}
function flowNotes(summary){
  const missing=[...new Set([...summary.opening.missing,...summary.closing.missing])],below=summary.coins.filter(item=>item.closing<0).map(item=>item.asset),notes=[];
  if(missing.length)notes.push(`No price yet for ${missing.slice(0,5).join(', ')}${missing.length>5?` and ${missing.length-5} more`:''}: left out of the balances.`);
  if(summary.unpriced)notes.push(`${plural(summary.unpriced,'amount')} without a price ${summary.unpriced===1?'is':'are'} left out of the net cash flow.`);
  if(below.length)notes.push(`${below.slice(0,5).join(', ')} ${below.length===1?'is':'are'} below zero: earlier transactions are missing.`);
  return notes;
}
function flowBarHtml(){
  const summary=flowSummary(),notes=flowNotes(summary),open=document.getElementById('flowCoins')?.open;
  const chip=(name,text,tone='')=>`<div class="flow-chip"><span>${name}</span><b class="${tone}">${text}</b></div>`;
  const priced=(item,side)=>{const found=item[`${side}Price`];return found?`${money(item[side]*found.price)}<small>at ${esc(moneyIn(found.price,db.settings.currency))} · ${esc(found.date)}</small>`:item[side]?'No price':money(0)};
  return`<div class="flow-bar-head"><div class="flow-chips">${chip('Opening balance',balanceText(summary.opening))}${chip('Closing balance',balanceText(summary.closing))}${chip('Net cash flow',money(summary.net),summary.net>0?'positive-amount':summary.net<0?'negative-amount':'')}</div>
  <div class="row"><button type="button" class="btn alt" id="flowPricesButton" onclick="updateFlowPrices()">Update prices</button><button type="button" class="btn" onclick="openGainLoss()">Calculate gain / loss</button></div></div>
  <p class="small">${esc(flowView.name)}${flowView.asset?` · ${esc(flowView.asset)}`:''} · ${esc(periodText())}. ${flowView.from?'':'Choose a From date to see an opening balance. '}${notes.map(esc).join(' ')} <span id="flowPricesStatus" aria-live="polite"></span></p>
  <details id="flowCoins" ${open?'open':''}><summary>Balances by coin</summary><div class="tablewrap"><table><thead><tr><th>COIN</th><th>OPENING</th><th>IN</th><th>OUT</th><th>FEES</th><th>CLOSING</th><th>OPENING VALUE</th><th>CLOSING VALUE</th></tr></thead><tbody>${summary.coins.map(item=>`<tr><td><b>${esc(item.asset)}</b></td><td>${quantity(item.opening)}</td><td>${quantity(item.in)}</td><td>${quantity(item.out)}</td><td>${quantity(item.fee)}</td><td class="${item.closing<0?'negative-amount':''}">${quantity(item.closing)}</td><td>${priced(item,'opening')}</td><td>${priced(item,'closing')}</td></tr>`).join('')||'<tr><td colspan="8" class="empty-state">No movements in this period.</td></tr>'}</tbody></table></div><p class="small">Balances are coins held × their price on that day. Net cash flow is what came in less what went out and fees, at the price of each transaction. The rest of the change in balance is price movement.</p></details>`;
}
// The page calls this whenever its list changes, with the wallet's rows and the date / coin filters.
function showFlowBar(view){
  Object.assign(flowView,view);
  const element=document.getElementById('flowBar');if(element)element.innerHTML=flowBarHtml();
}
// Fetches every price the figures need: transactions, coin fees, and coins held at the start and end.
async function updateFlowPrices(){
  const status=text=>document.querySelectorAll('#flowPricesStatus,#gainPricesStatus').forEach(element=>{element.textContent=text}),busy=on=>document.querySelectorAll('#flowPricesButton,#gainPricesButton').forEach(button=>{button.disabled=on});
  busy(true);status('Fetching prices from Binance…');
  const failures=[],coins=new Set(flowView.rows.filter(tx=>!tx.spam&&!tx.nft).flatMap(tx=>[tx.asset,Number(tx.fee)>0?tx.feeAsset:'']).filter(Boolean).map(asset=>String(asset).toUpperCase()));
  try{
    const result=await priceMissingTransactions(db.transactions.filter(tx=>!tx.nft&&coins.has(String(tx.asset||'').toUpperCase())),status);
    failures.push(...result.failures);
    db.coinPrices=db.coinPrices||{};
    const wanted=new Map(),want=(asset,date)=>{if(!wanted.has(asset))wanted.set(asset,new Set());wanted.get(asset).add(date)};
    for(const tx of db.transactions)if(Number(tx.fee)>0&&!tx.spam&&coins.has(String(tx.asset||'').toUpperCase())&&transactionFeeValue(tx)===null&&cryptoFeeAsset(tx))want(cryptoFeeAsset(tx),tx.date);
    const today=todayUtc(),summary=flowSummary(),live=new Set();
    for(const item of summary.coins){
      if(item.opening)want(item.asset,dayBefore(flowView.from));
      if(item.closing){if(flowView.to&&flowView.to<today)want(item.asset,flowView.to);else live.add(item.asset)}
    }
    for(const [asset,dates] of wanted){
      const missing=[...dates].filter(date=>!(Number(db.coinPrices[coinPriceKey(asset,date)])>0));if(!missing.length)continue;
      status(`Fetching ${asset} prices…`);
      try{const prices=await binanceHistoricalPrices(asset,missing,db.settings.currency);for(const date of missing){const record=prices.get(date);if(record)db.coinPrices[coinPriceKey(asset,date)]=record.price;else failures.push(`${asset} (${date}): no Binance daily price`)}}
      catch(error){failures.push(`${asset}: ${error.message}`)}
    }
    db.marketPrices=db.marketPrices||{};
    for(const asset of live){
      status(`Fetching the ${asset} price now…`);
      try{const record=await binanceCurrentPrice(asset,db.settings.currency);db.marketPrices[asset]={source:'Binance',symbol:record.symbol,price:record.price,currency:db.settings.currency,lastUpdatedAt:new Date().toISOString()}}
      catch(error){failures.push(`${asset}: ${error.message}`)}
    }
    save();
    flowView.refresh?.();if(document.getElementById('gainLossBody'))renderGainLoss();
    status(`Prices updated.${priceFailureText([...new Set(failures)])}`);
  }catch(error){status(`Prices could not be updated: ${error.message}`)}
  finally{busy(false)}
}

/* ---------- Gain / loss ---------- */
const gainMethod=()=>usesUSTaxProfile()?'FIFO':db.settings.method;
function gainLossFigures(view=flowView){
  // Costs are matched over the whole subledger, so a coin moved between your wallets keeps its cost.
  const result=calculateTaxResults(db.transactions,gainMethod()),rows=new Set(view.rows);
  const inPeriod=tx=>rows.has(tx)&&!tx.spam&&(!view.asset||String(tx.asset||'').toUpperCase()===view.asset)&&(!view.from||String(tx.date||'')>=view.from)&&(!view.to||String(tx.date||'')<=view.to);
  const sales=result.sales.filter(sale=>inPeriod(sale.tx)),done=sales.filter(sale=>sale.complete),period=view.rows.filter(inPeriod);
  const income=new Map(),sum=(list,pick)=>list.reduce((total,item)=>total+pick(item),0);let incomeUnpriced=0;
  for(const label of TxFlows.LABELS)if(label.type==='Reward')income.set(label.name,0);
  for(const tx of period)if(tx.type==='Reward'){const value=transactionPrice(tx),name=TxFlows.labelOf(tx).name;if(value===null)incomeUnpriced++;else income.set(name,income.get(name)+value)}
  return{supported:result.supported,sales,done,income,incomeUnpriced,incomeTotal:sum([...income.values()],value=>value),
    gain:sum(done,sale=>sale.gain),gains:sum(done.filter(sale=>sale.gain>0),sale=>sale.gain),losses:sum(done.filter(sale=>sale.gain<0),sale=>sale.gain),
    proceeds:sum(done,sale=>sale.netProceeds),cost:sum(done,sale=>sale.costBasis),
    payments:sum(sales.filter(sale=>TxFlows.labelOf(sale.tx).id==='payment'),sale=>sale.grossProceeds||0),unlabelled:period.filter(TxFlows.needsLabel).length};
}
function openGainLoss(){
  flowDialog(`${flowHead('Gain / loss')}<div id="gainLossBody"></div>`,'Gain and loss');
  document.getElementById('flowDialog').classList.add('gain-panel');
  renderGainLoss();
}
function renderGainLoss(){
  const body=document.getElementById('gainLossBody');if(!body)return;
  const figures=gainLossFigures(),summary=flowSummary(),waiting=figures.sales.length-figures.done.length;
  const line=(name,text,tone='')=>`<div class="report"><span>${name}</span><b class="${tone}">${text}</b></div>`,tone=value=>value>0?'positive-amount':value<0?'negative-amount':'';
  const gain=!figures.supported?'Choose a method':!figures.sales.length?money(0):!figures.done.length?'Not complete yet':`${money(figures.gain)}${waiting?' (partial)':''}`;
  const reason=sale=>sale.grossProceeds===null?'No price for the sale':sale.fee===null?'No price for the fee':'Cost not known for '+quantity(sale.unknownQty)+' '+sale.asset;
  const sales=[...figures.sales].sort((a,b)=>Number(a.complete)-Number(b.complete)||String(b.tx.date).localeCompare(String(a.tx.date))),limit=200;
  body.innerHTML=`<p class="small">${esc(flowView.name)}${flowView.asset?` · ${esc(flowView.asset)}`:''} · ${esc(periodText())} · ${esc(gainMethod())} · calculated ${esc(new Date().toLocaleString())}</p>
  ${figures.unlabelled?`<div class="sync-message error">${plural(figures.unlabelled,'transaction')} ${figures.unlabelled===1?'has':'have'} no label. A sale only counts once it is labelled Sell or Payment, and its cost is only known when the purchase is labelled Buy. <button type="button" class="link" onclick="showUnlabelled()">Label them</button></div>`:''}
  <section class="gain-card"><h3>Summary</h3>${line('Realized gain / loss',gain,figures.done.length?tone(figures.gain):'')}${line('Opening balance',balanceText(summary.opening))}${line('Closing balance',balanceText(summary.closing))}${line('Total received',money(summary.received))}${line('Total spent',money(summary.spent+summary.fees))}${line('Net cash flow',money(summary.net),tone(summary.net))}
  <p class="small">${flowNotes(summary).map(esc).join(' ')}</p></section>
  <section class="gain-card"><h3>Details</h3>${line('Income',money(figures.incomeTotal))}${[...figures.income].map(([name,value])=>`<div class="report sub"><span>${esc(name)}</span><span>${money(value)}</span></div>`).join('')}${figures.incomeUnpriced?`<p class="small">${plural(figures.incomeUnpriced,'income transaction')} without a price ${figures.incomeUnpriced===1?'is':'are'} left out.</p>`:''}
  ${line('Realized gain / loss',gain)}<div class="report sub"><span>Gains</span><span>${money(figures.gains)}</span></div><div class="report sub"><span>Losses</span><span>${money(figures.losses)}</span></div><div class="report sub"><span>Sale proceeds, after fees</span><span>${money(figures.proceeds)}</span></div><div class="report sub"><span>Cost of what was sold</span><span>${money(figures.cost)}</span></div>
  ${line('Spending',money(figures.payments+summary.fees))}<div class="report sub"><span>Payments</span><span>${money(figures.payments)}</span></div><div class="report sub"><span>Fees paid in coins</span><span>${money(summary.fees)}</span></div></section>
  <section class="gain-card"><h3>Sales</h3>${waiting?`<p class="small">${plural(waiting,'sale')} cannot be calculated yet and ${waiting===1?'is':'are'} not in the total.</p>`:''}<div class="tablewrap"><table><thead><tr><th>DATE</th><th>COIN</th><th>PROCEEDS</th><th>COST</th><th>GAIN / LOSS</th></tr></thead><tbody>${sales.slice(0,limit).map(sale=>`<tr><td>${esc(sale.tx.date)}</td><td>${quantity(sale.qty)} <b>${esc(sale.asset)}</b></td><td>${sale.netProceeds===null?'—':money(sale.netProceeds)}</td><td>${sale.complete?money(sale.costBasis):'—'}</td><td class="${sale.complete?tone(sale.gain):''}">${sale.complete?money(sale.gain):`<span class="tag pending">${esc(reason(sale))}</span>`}</td></tr>`).join('')||'<tr><td colspan="5" class="empty-state">No transaction in this period is labelled Sell or Payment.</td></tr>'}</tbody></table></div>${sales.length>limit?`<p class="small">Showing ${limit} of ${sales.length}. The Crypto Tax page lists all.</p>`:''}</section>
  <p class="small">An estimate for your review, not tax advice. ${usesUSTaxProfile()?'The United States setting uses FIFO.':'Change the method on the <a href="tax.html">Crypto Tax</a> page.'} <span id="gainPricesStatus" aria-live="polite"></span></p>
  <div class="flow-actions"><button type="button" class="btn alt" onclick="closeFlowDialog()">Close</button><button type="button" class="btn" id="gainPricesButton" onclick="updateFlowPrices()">Get missing prices</button></div>`;
}
function showUnlabelled(){
  closeFlowDialog();
  if(page==='transactions'){setTransactionTab('unlabelled');return}
  const only=document.getElementById('walletUnlabelled');
  if(only){only.checked=true;only.dispatchEvent(new Event('input'));document.getElementById('walletActivity').scrollIntoView({behavior:'smooth'})}
}
