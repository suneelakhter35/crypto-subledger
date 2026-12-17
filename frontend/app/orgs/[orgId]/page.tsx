"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AppShell, Notice } from "../../../components/AppShell";
import { canWrite, useOrganization, useUser } from "../../../components/session";
import { api } from "../../../lib/api";
import { CHAINS, chainName, dateTime, exchangeName, shortAddress } from "../../../lib/format";
import type { ExchangeAccount, ImportRun, Wallet } from "../../../lib/types";

const FEEDS = ["txlist", "txlistinternal", "tokentx"];

function runTotals(run: ImportRun) {
  const s = run.stats as Record<string, any>;
  if (typeof s.inserted === "number") return { inserted: s.inserted, duplicates: s.duplicates, rejected: s.rejected };
  const sum = (k: string) => FEEDS.reduce((n, f) => n + (s[f]?.[k] ?? 0), 0);
  return { inserted: sum("inserted"), duplicates: sum("duplicates"), rejected: sum("rejected") };
}

export default function SourcesPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const user = useUser();
  const { org, error: orgError } = useOrganization(orgId);
  const writable = canWrite(org);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [accounts, setAccounts] = useState<ExchangeAccount[]>([]);
  const [runs, setRuns] = useState<ImportRun[]>([]);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  const loadRuns = useCallback(
    () => api<ImportRun[]>(`/organizations/${orgId}/blockchain/import-runs?limit=20`).then(setRuns),
    [orgId],
  );
  const loadAll = useCallback(async () => {
    const [w, a] = await Promise.all([
      api<Wallet[]>(`/organizations/${orgId}/blockchain/wallets`),
      api<ExchangeAccount[]>(`/organizations/${orgId}/exchange-accounts`),
      loadRuns(),
    ]);
    setWallets(w);
    setAccounts(a);
  }, [orgId, loadRuns]);

  useEffect(() => { if (user) loadAll().catch((e: Error) => setMessage({ kind: "error", text: e.message })); }, [user, loadAll]);

  // Poll while a sync is queued or running.
  const active = runs.some((r) => r.status === "queued" || r.status === "running");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => loadRuns().catch(() => undefined), 2000);
    return () => clearInterval(timer);
  }, [active, loadRuns]);

  const sourceName = (run: ImportRun) => {
    if (run.wallet_id) {
      const w = wallets.find((x) => x.id === run.wallet_id);
      return w ? `${w.label || shortAddress(w.address)} · ${chainName(w.chain_id)}` : "Wallet";
    }
    const a = accounts.find((x) => x.id === run.exchange_account_id);
    return a ? `${a.label} · ${exchangeName(a.exchange)}` : "Exchange account";
  };

  async function act(action: () => Promise<unknown>, success: string) {
    setMessage(null);
    try {
      await action();
      setMessage({ kind: "success", text: success });
      await loadAll();
    } catch (err) {
      setMessage({ kind: "error", text: (err as Error).message });
    }
  }

  return (
    <AppShell user={user} org={org}>
      {orgError && <Notice kind="error">{orgError}</Notice>}
      {message && <Notice kind={message.kind}>{message.text}</Notice>}

      <section>
        <div className="section-head">
          <h2>Wallets</h2>
          <span className="muted small">Synced server-side from Etherscan. Public addresses only.</span>
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Label</th><th>Network</th><th>Address</th><th /></tr></thead>
          <tbody>
            {wallets.length === 0 && <tr><td colSpan={4} className="muted">No wallets yet.</td></tr>}
            {wallets.map((w) => (
              <tr key={w.id}>
                <td>{w.label || "—"}</td>
                <td>{chainName(w.chain_id)}</td>
                <td className="mono" title={w.address}>{shortAddress(w.address)}</td>
                <td className="actions-cell">
                  <Link className="btn ghost small" href={`/orgs/${orgId}/review?source=wallet:${w.id}`}>Review</Link>
                  {writable && (
                    <button className="btn small" onClick={() => act(
                      () => api(`/organizations/${orgId}/blockchain/wallets/${w.id}/sync`, { method: "POST" }),
                      "Sync started. Progress appears under Recent imports.",
                    )}>Sync</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {writable && <AddWallet orgId={orgId} onDone={(text) => act(async () => undefined, text)} onError={(text) => setMessage({ kind: "error", text })} />}
      </section>

      <section>
        <div className="section-head">
          <h2>Exchange accounts</h2>
          <span className="muted small">Upload CSV exports: Coinbase, Binance, Kraken or a generic CSV. Apna SubLedger imports appear here too.</span>
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Label</th><th>Exchange</th><th /></tr></thead>
          <tbody>
            {accounts.length === 0 && <tr><td colSpan={3} className="muted">No exchange accounts yet.</td></tr>}
            {accounts.map((a) => (
              <tr key={a.id}>
                <td>{a.label}</td>
                <td>{exchangeName(a.exchange)}</td>
                <td className="actions-cell">
                  <Link className="btn ghost small" href={`/orgs/${orgId}/review?source=exchange:${a.id}`}>Review</Link>
                  {writable && a.exchange !== "apna" && <UploadButton orgId={orgId} account={a} onResult={(kind, text) => { setMessage({ kind, text }); loadAll().catch(() => undefined); }} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {writable && <AddExchangeAccount orgId={orgId} onDone={(text) => act(async () => undefined, text)} onError={(text) => setMessage({ kind: "error", text })} />}
      </section>

      <section>
        <div className="section-head">
          <h2>Recent imports</h2>
          {active && <span className="pulse small">Sync in progress…</span>}
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Started</th><th>Source</th><th>Status</th><th className="num">Added</th><th className="num">Duplicates</th><th className="num">Rejected</th><th>Detail</th></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={7} className="muted">No imports yet.</td></tr>}
            {runs.map((r) => {
              const t = runTotals(r);
              const samples = (r.stats.rejected_samples as string[] | undefined) ?? [];
              return (
                <tr key={r.id}>
                  <td>{dateTime(r.created_at)}</td>
                  <td>{sourceName(r)}</td>
                  <td><span className={`status ${r.status}`}>{r.status}</span></td>
                  <td className="num">{t.inserted}</td>
                  <td className="num">{t.duplicates}</td>
                  <td className="num">{t.rejected}</td>
                  <td className="small">
                    {r.error && <span className="error-text">{r.error}</span>}
                    {typeof r.stats.file_name === "string" && <span className="muted">{r.stats.file_name as string} </span>}
                    {samples.length > 0 && (
                      <details><summary>{samples.length} rejected row{samples.length === 1 ? "" : "s"}</summary>
                        <ul>{samples.map((s) => <li key={s}>{s}</li>)}</ul>
                      </details>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </section>
    </AppShell>
  );
}

function AddWallet({ orgId, onDone, onError }: { orgId: string; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [chain, setChain] = useState("1");
  const [address, setAddress] = useState("");
  const [labelText, setLabel] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/organizations/${orgId}/blockchain/wallets`, {
        method: "POST", json: { chain_id: Number(chain), address: address.trim(), label: labelText || null },
      });
      setAddress(""); setLabel("");
      onDone("Wallet added.");
    } catch (err) { onError((err as Error).message); }
  }
  return (
    <form className="inline-form" onSubmit={submit}>
      <label>Network<select value={chain} onChange={(e) => setChain(e.target.value)}>
        {Object.entries(CHAINS).map(([id, c]) => <option key={id} value={id}>{c.name}</option>)}
      </select></label>
      <label className="grow">Public address<input required pattern="0x[0-9a-fA-F]{40}" placeholder="0x…" value={address} onChange={(e) => setAddress(e.target.value)} /></label>
      <label>Label<input maxLength={120} value={labelText} onChange={(e) => setLabel(e.target.value)} /></label>
      <button className="btn">Add wallet</button>
    </form>
  );
}

function AddExchangeAccount({ orgId, onDone, onError }: { orgId: string; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [exchange, setExchange] = useState("coinbase");
  const [labelText, setLabel] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/organizations/${orgId}/exchange-accounts`, { method: "POST", json: { exchange, label: labelText } });
      setLabel("");
      onDone("Exchange account added.");
    } catch (err) { onError((err as Error).message); }
  }
  return (
    <form className="inline-form" onSubmit={submit}>
      <label>Exchange<select value={exchange} onChange={(e) => setExchange(e.target.value)}>
        <option value="coinbase">Coinbase</option><option value="binance">Binance</option>
        <option value="kraken">Kraken</option><option value="other">Other (generic CSV)</option>
      </select></label>
      <label className="grow">Label<input required maxLength={120} placeholder="e.g. Main account" value={labelText} onChange={(e) => setLabel(e.target.value)} /></label>
      <button className="btn">Add account</button>
    </form>
  );
}

function UploadButton({ orgId, account, onResult }: {
  orgId: string; account: ExchangeAccount; onResult: (kind: "error" | "success", text: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    setBusy(true);
    const body = new FormData();
    body.append("file", file);
    try {
      const run = await api<ImportRun>(`/organizations/${orgId}/exchange-accounts/${account.id}/imports`, { method: "POST", body });
      const s = run.stats as Record<string, number>;
      onResult("success", `${file.name}: ${s.inserted} added, ${s.duplicates} duplicates skipped, ${s.rejected} rejected.`);
    } catch (err) {
      onResult("error", `${file.name}: ${(err as Error).message}`);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <>
      <input ref={input} type="file" accept=".csv,text/csv" hidden aria-label={`Upload CSV to ${account.label}`}
        onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      <button className="btn small" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Uploading…" : "Upload CSV"}</button>
    </>
  );
}
