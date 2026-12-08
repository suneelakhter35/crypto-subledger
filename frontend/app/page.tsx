const modules = [
  ["Transactions", "Import and normalize exchange, wallet, and chain activity"],
  ["Accounting ledger", "Balanced journals, accounts, and audit-ready postings"],
  ["Reconciliation", "Compare source balances with calculated ledger balances"],
  ["Cost basis & tax", "Acquisition lots, disposals, and configurable tax methods"],
];

export default function Home() {
  return (
    <main className="shell">
      <header className="topbar"><span className="mark">CS</span><strong>Crypto SubLedger</strong><span className="status">Foundation preview</span></header>
      <section className="hero">
        <p className="eyebrow">CRYPTO FINANCE OPERATING SYSTEM</p>
        <h1>One ledger for every<br /><span>digital asset.</span></h1>
        <p className="intro">A traceable accounting foundation for crypto transactions, financial reporting, and tax calculations.</p>
        <div className="actions"><a href="http://localhost:8000/docs">Explore API</a><a className="secondary" href="https://github.com">GitHub</a></div>
      </section>
      <section className="grid">{modules.map(([title, description], i) => <article className="tile" key={title}><small>0{i + 1}</small><h2>{title}</h2><p>{description}</p><span className="planned">PLANNED MODULE</span></article>)}</section>
      <footer>Built around immutable journals, decimal precision, and source-level auditability.</footer>
    </main>
  );
}
