"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { api } from "../lib/api";
import type { ExchangeAccount, ImportRun, Organization } from "../lib/types";
import { Notice } from "./AppShell";

interface Preview {
  file: File;
  org: string;
  currency: string;
  transactions: number;
  reviewed: number;
  journalEntries: number;
  wallets: number;
  accounts: number;
}

interface Result {
  orgId: string;
  account: ExchangeAccount;
  run: ImportRun;
}

const NEW = "__new__";

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** Reads the backup locally for a preview; nothing is sent until the user confirms. */
async function readPreview(file: File): Promise<Preview> {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("This file is not valid JSON. Choose the file from Import / Export > Download JSON backup.");
  }
  const settings = (data?.settings ?? {}) as Record<string, unknown>;
  if (!Array.isArray(data?.transactions) || typeof settings.currency !== "string") {
    throw new Error("This does not look like an Apna SubLedger backup (no transactions or settings).");
  }
  const transactions = data.transactions as Record<string, unknown>[];
  return {
    file,
    org: typeof settings.org === "string" && settings.org.trim() ? settings.org.trim() : "Apna SubLedger",
    currency: settings.currency,
    transactions: transactions.length,
    reviewed: transactions.filter((t) => t?.status === "Reviewed").length,
    journalEntries: count(data.journalEntries),
    wallets: count(data.wallets),
    accounts: count(data.accounts),
  };
}

export function ApnaImport({ orgs, onImported }: { orgs: Organization[]; onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [target, setTarget] = useState(NEW);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const eligible = orgs.filter((o) => (o.role === "owner" || o.role === "admin") && o.functional_currency === preview?.currency);

  async function choose(file: File | undefined) {
    setError(null);
    setResult(null);
    setPreview(null);
    if (!file) return;
    try {
      const next = await readPreview(file);
      setPreview(next);
      // Default to the organization this backup was imported into before, so a re-import
      // tops it up instead of creating a second copy.
      const same = orgs.find((o) => (o.role === "owner" || o.role === "admin")
        && o.name === next.org && o.functional_currency === next.currency);
      setTarget(same ? same.id : NEW);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (input.current) input.current.value = "";
    }
  }

  async function runImport() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    let createdOrg: string | null = null;
    try {
      let orgId = target;
      if (target === NEW) {
        const org = await api<Organization>("/organizations", {
          method: "POST", json: { name: preview.org.slice(0, 160), functional_currency: preview.currency },
        });
        orgId = createdOrg = org.id;
      }
      const body = new FormData();
      body.append("file", preview.file);
      const res = await api<{ exchange_account: ExchangeAccount; import_run: ImportRun }>(
        `/organizations/${orgId}/apna-backup`, { method: "POST", body },
      );
      setResult({ orgId, account: res.exchange_account, run: res.import_run });
      setPreview(null);
      onImported();
    } catch (e) {
      const message = (e as Error).message;
      setError(createdOrg
        ? `${message} The new organization was created but is empty; you can import into it again once this is fixed.`
        : message);
      if (createdOrg) onImported();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel import-panel">
      <h2>Import from Apna SubLedger</h2>
      <p className="muted small">
        In Apna SubLedger, open Import / Export and click <strong>Download JSON backup</strong>, then choose that file here.
        Your transactions, review status, prices, chart of accounts, posted journal entries and EVM wallets come across.
        The file is checked in your browser first; nothing is sent until you confirm.
      </p>
      <input ref={input} type="file" accept=".json,application/json" hidden aria-label="Choose Apna SubLedger backup"
        onChange={(e) => choose(e.target.files?.[0])} />
      <button className="btn ghost" onClick={() => input.current?.click()} disabled={busy}>Choose backup file…</button>

      {error && <Notice kind="error">{error}</Notice>}

      {preview && (
        <div className="import-preview">
          <dl className="facts">
            <div><dt>Organization</dt><dd>{preview.org}</dd></div>
            <div><dt>Currency</dt><dd>{preview.currency}</dd></div>
            <div><dt>Transactions</dt><dd>{preview.transactions} ({preview.reviewed} reviewed)</dd></div>
            <div><dt>Journal entries</dt><dd>{preview.journalEntries}</dd></div>
            <div><dt>Accounts</dt><dd>{preview.accounts}</dd></div>
            <div><dt>Wallets</dt><dd>{preview.wallets}</dd></div>
          </dl>
          <div className="inline-form">
            <label className="grow">Import into
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value={NEW}>A new organization: “{preview.org}” ({preview.currency})</option>
                {eligible.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.functional_currency})</option>)}
              </select>
            </label>
            <button className="btn" disabled={busy} onClick={runImport}>{busy ? "Importing…" : "Import backup"}</button>
            <button className="btn ghost" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
          </div>
          {orgs.some((o) => o.functional_currency !== preview.currency) && (
            <p className="muted small">Only organizations that use {preview.currency} and where you are an owner or admin are listed.</p>
          )}
        </div>
      )}

      {result && <ImportSummary result={result} />}
    </section>
  );
}

function ImportSummary({ result }: { result: Result }) {
  const s = result.run.stats as Record<string, any>;
  const later = (s.kept_for_later ?? {}) as Record<string, unknown>;
  const laterText = Object.entries(later).map(([k, v]) =>
    k === "binanceSymbols" ? `${Object.keys(v as object).length} Binance symbol mapping(s)` : `${k}: ${String(v)}`);
  return (
    <div className="import-result">
      <Notice kind="success">
        Imported {s.inserted} transaction{s.inserted === 1 ? "" : "s"}
        {s.duplicates ? `, skipped ${s.duplicates} already imported` : ""}
        {s.rejected ? `, ${s.rejected} could not be read` : ""}.
      </Notice>
      <dl className="facts">
        <div><dt>Reviewed in Apna</dt><dd>{s.reviewed_carried_over}</dd></div>
        <div><dt>Journal entries</dt><dd>{s.journal_entries_imported} posted{s.journal_entries_existing ? `, ${s.journal_entries_existing} already here` : ""}{s.journal_entries_skipped ? `, ${s.journal_entries_skipped} skipped` : ""}</dd></div>
        <div><dt>Accounts</dt><dd>{s.accounts_created} added{s.accounts_existing ? `, ${s.accounts_existing} already here` : ""}</dd></div>
        <div><dt>Wallets</dt><dd>{s.wallets_created} added{s.wallets_existing ? `, ${s.wallets_existing} already here` : ""}{s.wallets_not_supported ? `, ${s.wallets_not_supported} not supported yet` : ""}</dd></div>
        {s.changed_since_last_import > 0 && <div><dt>Changed since last import</dt><dd>{s.changed_since_last_import} (kept as before; the new versions are stored with this import)</dd></div>}
      </dl>
      {laterText.length > 0 && <p className="muted small">Kept for features not built here yet: {laterText.join(" · ")}.</p>}
      {(s.rejected_samples?.length > 0 || s.warnings?.length > 0) && (
        <details>
          <summary>{(s.rejected_samples?.length ?? 0) + (s.warning_count ?? 0)} note(s) to check</summary>
          <ul className="small">
            {[...(s.rejected_samples ?? []), ...(s.warnings ?? [])].map((w: string, i: number) => <li key={i}>{w}</li>)}
          </ul>
          {s.warning_count > (s.warnings?.length ?? 0) && <p className="muted small">Only the first {s.warnings.length} are shown.</p>}
        </details>
      )}
      <div className="actions-row">
        <Link className="btn" href={`/orgs/${result.orgId}/review?source=exchange:${result.account.id}&status=unreviewed`}>Review imported transactions</Link>
        <Link className="btn ghost" href={`/orgs/${result.orgId}`}>Open organization</Link>
      </div>
    </div>
  );
}
