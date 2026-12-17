"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { AppShell, Notice } from "../../../../components/AppShell";
import { canWrite, useOrganization, useUser } from "../../../../components/session";
import { api } from "../../../../lib/api";
import { CHAINS, amount, chainName, dateTime, exchangeName, label, plainDecimal, shortAddress } from "../../../../lib/format";
import { suggestBlockchain, suggestExchange } from "../../../../lib/suggest";
import {
  type BlockchainEvent, CLASSIFICATIONS, type Classification, type ExchangeAccount, type ExchangeEvent,
  type Wallet,
} from "../../../../lib/types";

const PAGE = 100;
type StatusFilter = "unreviewed" | "reviewed" | "all";

interface Row {
  id: string;
  when: string;
  kind: string;
  direction: "in" | "out" | "self" | "";
  amount: string;
  asset: string;
  fee: string | null;
  detail: React.ReactNode;
  classification: Classification;
  reviewed: boolean;
  note: string | null;
  suggestion: Classification;
}

export default function ReviewPage() {
  return <Suspense fallback={null}><Review /></Suspense>;
}

function Review() {
  const { orgId } = useParams<{ orgId: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const user = useUser();
  const { org } = useOrganization(orgId);
  const writable = canWrite(org);

  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [accounts, setAccounts] = useState<ExchangeAccount[]>([]);
  const source = params.get("source") || "";
  const status = (params.get("status") as StatusFilter) || "unreviewed";
  const group = params.get("group") || "";

  const [rows, setRows] = useState<Row[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { classification?: Classification; note?: string }>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkClass, setBulkClass] = useState<Classification | "suggested">("suggested");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    Promise.all([
      api<Wallet[]>(`/organizations/${orgId}/blockchain/wallets`),
      api<ExchangeAccount[]>(`/organizations/${orgId}/exchange-accounts`),
    ]).then(([w, a]) => {
      setWallets(w);
      setAccounts(a);
      if (!source) {
        const first = w[0] ? `wallet:${w[0].id}` : a[0] ? `exchange:${a[0].id}` : "";
        if (first) setQuery({ source: first });
      }
    }).catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, orgId]);

  function setQuery(update: Record<string, string>) {
    const next = new URLSearchParams(params.toString());
    Object.entries(update).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    router.replace(`/orgs/${orgId}/review?${next.toString()}`);
  }

  const [sourceType, sourceId] = source.split(":") as ["wallet" | "exchange" | "", string];
  const wallet = wallets.find((w) => w.id === sourceId);

  const toRows = useCallback((items: (BlockchainEvent | ExchangeEvent)[]): Row[] => {
    if (sourceType === "wallet") {
      const explorer = wallet ? CHAINS[wallet.chain_id]?.explorer : undefined;
      return (items as BlockchainEvent[]).map((e) => {
        const w = (wallet?.address || "").toLowerCase();
        const from = (e.from_address || "").toLowerCase(), to = (e.to_address || "").toLowerCase();
        const direction = from === w && to === w ? "self" : to === w ? "in" : from === w ? "out" : "";
        const counterparty = direction === "in" ? e.from_address : e.to_address;
        return {
          id: e.id, when: e.block_timestamp, kind: e.tx_type, direction, amount: e.amount, asset: e.asset_symbol,
          fee: e.fee_amount && Number(e.fee_amount) > 0 ? `${amount(e.fee_amount)} ${e.fee_asset ?? ""}` : null,
          detail: (
            <>
              <span className="muted">{direction === "in" ? "from" : "to"} </span>
              <span className="mono nowrap" title={counterparty || ""}>{shortAddress(counterparty)}</span>{" "}
              {explorer ? <a className="mono muted nowrap" href={`${explorer}/tx/${e.tx_hash}`} target="_blank" rel="noreferrer">{shortAddress(e.tx_hash)} ↗</a>
                : <span className="mono muted">{shortAddress(e.tx_hash)}</span>}
            </>
          ),
          classification: e.classification, reviewed: e.review_status === "reviewed", note: e.review_note,
          suggestion: suggestBlockchain(e, wallet?.address || ""),
        };
      });
    }
    return (items as ExchangeEvent[]).map((e) => ({
      id: e.id, when: e.occurred_at, kind: e.event_type, direction: e.direction, amount: e.amount, asset: e.asset,
      fee: e.fee_amount ? `${amount(e.fee_amount)} ${e.fee_asset ?? ""}` : null,
      detail: (
        <>
          {e.price && <span>@ {amount(e.price)} {e.price_currency} </span>}
          <span className="muted">{e.source_type}</span>
          {e.description && <span className="muted"> · {e.description}</span>}
          {e.group_ref && (
            <button className="chip" title="Show all legs of this trade" onClick={() => setQuery({ group: e.group_ref!, status: "all" })}>legs</button>
          )}
        </>
      ),
      classification: e.classification, reviewed: e.review_status === "reviewed", note: e.review_note,
      suggestion: suggestExchange(e),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceType, wallet]);

  const listUrl = useCallback((offset: number) => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (status !== "all") q.set("review_status", status);
    if (sourceType === "exchange" && group) q.set("group_ref", group);
    return sourceType === "wallet"
      ? `/organizations/${orgId}/blockchain/wallets/${sourceId}/events?${q}`
      : `/organizations/${orgId}/exchange-accounts/${sourceId}/events?${q}`;
  }, [orgId, sourceType, sourceId, status, group]);

  const load = useCallback(async (offset = 0) => {
    if (!sourceType || !sourceId || (sourceType === "wallet" && !wallet)) return;
    setLoading(true);
    setError(null);
    try {
      const items = await api<(BlockchainEvent | ExchangeEvent)[]>(listUrl(offset));
      const mapped = toRows(items);
      setRows((prev) => (offset === 0 ? mapped : [...prev, ...mapped]));
      setMore(items.length === PAGE);
      if (offset === 0) { setSelected(new Set()); setDrafts({}); }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [sourceType, sourceId, wallet, listUrl, toRows]);

  useEffect(() => { if (user) load(0); }, [user, load]);

  const patchUrl = (id: string) => sourceType === "wallet"
    ? `/organizations/${orgId}/blockchain/events/${id}` : `/organizations/${orgId}/exchange-events/${id}`;

  const effective = (r: Row): Classification =>
    drafts[r.id]?.classification ?? (r.classification === "needs_review" ? r.suggestion : r.classification);

  async function save(r: Row, reviewed: boolean, classification = effective(r)) {
    const note = drafts[r.id]?.note;
    await api(patchUrl(r.id), {
      method: "PATCH",
      json: { classification, review_status: reviewed ? "reviewed" : "unreviewed", ...(note !== undefined ? { review_note: note } : {}) },
    });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); await load(0); }
  }

  const approveOne = (r: Row) => run(async () => {
    if (effective(r) === "needs_review") throw new Error("Choose a classification before approving.");
    await save(r, true);
  });
  const reopen = (r: Row) => run(() => save(r, false, r.classification));
  const approveSelected = () => run(async () => {
    const chosen = rows.filter((r) => selected.has(r.id));
    const skipped: string[] = [];
    for (const r of chosen) {
      const c = bulkClass === "suggested" ? effective(r) : bulkClass;
      if (c === "needs_review") { skipped.push(r.id); continue; }
      await save(r, true, c);
    }
    if (skipped.length) throw new Error(`${skipped.length} selected row(s) had no suggested classification and were left for manual review.`);
  });

  const sources = useMemo(() => [
    ...wallets.map((w) => ({ value: `wallet:${w.id}`, text: `${w.label || shortAddress(w.address)} · ${chainName(w.chain_id)}` })),
    ...accounts.map((a) => ({ value: `exchange:${a.id}`, text: `${a.label} · ${exchangeName(a.exchange)}` })),
  ], [wallets, accounts]);

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <AppShell user={user} org={org}>
      <div className="toolbar">
        <label>Source<select value={source} onChange={(e) => setQuery({ source: e.target.value, group: "" })}>
          {sources.length === 0 && <option value="">No sources yet</option>}
          {sources.map((s) => <option key={s.value} value={s.value}>{s.text}</option>)}
        </select></label>
        <div className="segmented" role="group" aria-label="Review status">
          {(["unreviewed", "reviewed", "all"] as const).map((s) => (
            <button key={s} className={status === s ? "on" : ""} onClick={() => setQuery({ status: s })}>{s}</button>
          ))}
        </div>
        {group && <button className="chip on" onClick={() => setQuery({ group: "" })}>trade {group.slice(0, 18)} ✕</button>}
        <span className="muted small grow-right">{rows.length}{more ? "+" : ""} shown</span>
      </div>

      {error && <Notice kind="error">{error}</Notice>}
      {!writable && org && <Notice>You have view-only access to this organization.</Notice>}

      {writable && selected.size > 0 && (
        <div className="bulkbar">
          <strong>{selected.size} selected</strong>
          <label>Classify as<select value={bulkClass} onChange={(e) => setBulkClass(e.target.value as Classification | "suggested")}>
            <option value="suggested">each row&apos;s suggestion</option>
            {CLASSIFICATIONS.filter((c) => c !== "needs_review").map((c) => <option key={c} value={c}>{label(c)}</option>)}
          </select></label>
          <button className="btn small" disabled={busy} onClick={approveSelected}>Approve selected</button>
          <button className="btn ghost small" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      <div className="table-wrap"><table className="data review">
        <thead>
          <tr>
            {writable && <th className="check"><input type="checkbox" aria-label="Select all" checked={allSelected}
              onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
            <th>When</th><th>Type</th><th className="num">Movement</th><th>Details</th><th>Classification</th><th>Note</th><th />
          </tr>
        </thead>
        <tbody>
          {!loading && rows.length === 0 && (
            <tr><td colSpan={8} className="empty">{source ? (status === "unreviewed" ? "Nothing left to review here." : "No transactions.") : "Add a wallet or exchange account on the Sources page first."}</td></tr>
          )}
          {rows.map((r) => {
            const value = effective(r);
            const suggested = r.classification === "needs_review" && drafts[r.id]?.classification === undefined && value !== "needs_review";
            return (
              <tr key={r.id} className={r.reviewed ? "done" : ""}>
                {writable && <td className="check"><input type="checkbox" aria-label="Select row" checked={selected.has(r.id)}
                  onChange={() => setSelected((s) => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} /></td>}
                <td className="nowrap small">{dateTime(r.when)}</td>
                <td className="capitalize">{label(r.kind)}</td>
                <td className="num nowrap">
                  <span className={`dir ${r.direction}`}>{amount(r.amount) === "0" ? "" : r.direction === "in" ? "+" : r.direction === "out" ? "−" : ""}</span>
                  <span title={`${plainDecimal(r.amount)} ${r.asset}`}>{amount(r.amount)}</span> <strong>{r.asset}</strong>
                  {r.fee && <div className="muted small">fee {r.fee}</div>}
                </td>
                <td className="small">{r.detail}</td>
                <td>
                  <select className={suggested ? "suggested" : ""} disabled={!writable || r.reviewed} value={value}
                    onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: { ...d[r.id], classification: e.target.value as Classification } }))}>
                    {CLASSIFICATIONS.map((c) => <option key={c} value={c}>{label(c)}</option>)}
                  </select>
                  {suggested && <div className="muted tiny">suggested</div>}
                </td>
                <td>
                  <input className="note" disabled={!writable || r.reviewed} maxLength={500} placeholder="Optional"
                    defaultValue={r.note ?? ""} onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: { ...d[r.id], note: e.target.value } }))} />
                </td>
                <td className="nowrap">
                  {writable && (r.reviewed
                    ? <button className="btn ghost small" disabled={busy} onClick={() => reopen(r)}>Reopen</button>
                    : <button className="btn small" disabled={busy || value === "needs_review"} onClick={() => approveOne(r)}>Approve</button>)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {loading && <p className="muted">Loading…</p>}
      {more && !loading && <button className="btn ghost" onClick={() => load(rows.length)}>Load more</button>}
    </AppShell>
  );
}
