"use client";

import { useParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { AppShell, Notice } from "../../../../components/AppShell";
import { canWrite, useOrganization, useUser } from "../../../../components/session";
import { api } from "../../../../lib/api";
import { amount, dateTime } from "../../../../lib/format";
import type { FetchPricesResult, LivePrices, PriceFailure, PriceMapping, PricingStatus } from "../../../../lib/types";

type Message = { kind: "error" | "success" | "info"; text: string } | null;

function dateSpan(first: string | null, last: string | null) {
  if (!first) return "";
  return first === last ? first : `${first} – ${last}`;
}

export default function PricingPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const user = useUser();
  const { org } = useOrganization(orgId);
  const writable = canWrite(org);

  const [status, setStatus] = useState<PricingStatus | null>(null);
  const [mappings, setMappings] = useState<PriceMapping[]>([]);
  const [failures, setFailures] = useState<PriceFailure[]>([]);
  const [live, setLive] = useState<LivePrices | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mapAsset, setMapAsset] = useState("");
  const [mapSymbol, setMapSymbol] = useState("");

  const load = useCallback(async () => {
    const [s, m] = await Promise.all([
      api<PricingStatus>(`/organizations/${orgId}/pricing/status`),
      api<PriceMapping[]>(`/organizations/${orgId}/pricing/mappings`),
    ]);
    setStatus(s);
    setMappings(m);
  }, [orgId]);

  useEffect(() => { if (user) load().catch((e: Error) => setMessage({ kind: "error", text: e.message })); }, [user, load]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try { await action(); } catch (e) { setMessage({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); setProgress(null); load().catch(() => undefined); }
  }

  // Each call prices up to 20 assets; keep calling while assets remain, as Apna went asset by asset.
  const fetchMissing = () => run(async () => {
    let priced = 0, failed = 0, calls = 0, rounds = 0;
    const seen: PriceFailure[] = [];
    let result: FetchPricesResult;
    do {
      setProgress(rounds === 0 ? "Fetching Binance daily prices…" : `Fetching Binance daily prices… ${priced} priced so far`);
      result = await api<FetchPricesResult>(`/organizations/${orgId}/pricing/fetch-missing`, { method: "POST" });
      priced += result.priced;
      failed += result.failed;
      calls += result.binance_calls;
      seen.push(...result.failures);
      rounds++;
    } while (result.assets_remaining > 0 && result.assets_processed > 0 && rounds < 50);
    setFailures(seen);
    if (!priced && !failed) {
      setMessage({ kind: "info", text: "No transactions needed a price." });
      return;
    }
    setMessage({
      kind: failed ? "info" : "success",
      text: `Binance pricing: ${priced} transaction${priced === 1 ? "" : "s"} priced in ${result.currency}` +
        `${failed ? `; ${failed} could not be priced (listed below)` : ""}. ${calls} Binance request${calls === 1 ? "" : "s"}.`,
    });
  });

  const fetchLive = () => run(async () => {
    setProgress("Fetching Binance live prices…");
    const result = await api<LivePrices>(`/organizations/${orgId}/pricing/live`);
    setLive(result);
    if (!result.prices.length && !result.failures.length) setMessage({ kind: "info", text: "No assets to price yet." });
  });

  const addMapping = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const created = await api<PriceMapping>(`/organizations/${orgId}/pricing/mappings`, {
        method: "POST", json: { asset: mapAsset.trim(), market_symbol: mapSymbol.trim() },
      });
      setMapAsset("");
      setMapSymbol("");
      setFailures((list) => list.filter((f) => f.asset_key !== created.asset));
      setMessage({ kind: "success", text: `Mapped ${created.asset} to ${created.market_symbol}. Fetch missing prices to use it.` });
    });
  };

  const deleteMapping = (m: PriceMapping) => run(async () => {
    await api(`/organizations/${orgId}/pricing/mappings/${m.id}`, { method: "DELETE" });
    setMessage({ kind: "success", text: `Removed the mapping for ${m.asset}. Prices already fetched with it are kept.` });
  });

  const fromApna = () => run(async () => {
    const result = await api<{ found: number; created: PriceMapping[]; problems: string[] }>(
      `/organizations/${orgId}/pricing/mappings/from-apna`, { method: "POST" });
    const parts = [`Found ${result.found} mapping${result.found === 1 ? "" : "s"} in imported Apna SubLedger settings; added ${result.created.length}.`];
    if (result.problems.length) parts.push(`Skipped: ${result.problems.join("; ")}`);
    setMessage({ kind: result.problems.length ? "info" : "success", text: parts.join(" ") });
  });

  const startMapping = (f: { asset: string; asset_key: string }) => {
    setMapAsset(f.asset_key);
    setMapSymbol("");
    document.getElementById("map-symbol")?.focus();
  };

  const currency = status?.currency ?? org?.functional_currency ?? "";
  const valued = status ? Object.values(status.valued).reduce((a, b) => a + b, 0) : 0;

  return (
    <AppShell user={user} org={org}>
      <div className="section-head">
        <h1>Pricing</h1>
        <span className="muted small">
          Binance public market data, no API key. Historical values use the daily close of the transaction&apos;s UTC date,
          as Apna SubLedger did.
        </span>
      </div>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {progress && <Notice kind="info"><span className="pulse">{progress}</span></Notice>}
      {status && !status.supported && (
        <Notice kind="error">
          Binance pricing does not support {status.currency}. It supports {status.supported_currencies.join(", ")}.
          Transactions can still be priced by hand on the Review page.
        </Notice>
      )}

      {status && (
        <div className="stats">
          <div className="panel stat"><span className="muted small">Reporting currency</span><strong>{currency}</strong></div>
          <div className="panel stat"><span className="muted small">Need a price</span><strong>{status.unpriced_events}</strong></div>
          <div className="panel stat"><span className="muted small">Priced from Binance</span><strong>{status.valued.market ?? 0}</strong></div>
          <div className="panel stat"><span className="muted small">Priced by hand</span><strong>{status.valued.manual ?? 0}</strong></div>
          {writable && (
            <div className="stat grow-right">
              <button className="btn" disabled={busy || !status.supported || status.unpriced_events === 0} onClick={fetchMissing}>
                Fetch missing prices
              </button>
              <div className="muted tiny" style={{ marginTop: 6 }}>{valued} stored valuation{valued === 1 ? "" : "s"}</div>
            </div>
          )}
        </div>
      )}

      <div className="pricing-grid">
        <div>
          {failures.length > 0 && (
            <section>
              <div className="section-head"><h2>Could not price</h2></div>
              <div className="table-wrap"><table className="data">
                <thead><tr><th>Asset</th><th className="num">Transactions</th><th>Dates</th><th>Reason</th>{writable && <th />}</tr></thead>
                <tbody>
                  {failures.map((f, i) => (
                    <tr key={`${f.asset_key}-${i}`}>
                      <td><strong>{f.asset}</strong>{f.asset_key !== f.asset && <div className="mono muted tiny">{f.asset_key}</div>}</td>
                      <td className="num">{f.events}</td>
                      <td className="nowrap small">{dateSpan(f.first_date, f.last_date)}</td>
                      <td className="small">{f.message}</td>
                      {writable && <td className="actions-cell"><button className="btn ghost small" onClick={() => startMapping(f)}>Map</button></td>}
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </section>
          )}

          <section>
            <div className="section-head">
              <h2>Waiting for a price</h2>
              <span className="muted small">Spam and ignored transactions are skipped. Prices that came with an import in {currency || "the reporting currency"} are kept.</span>
            </div>
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Asset</th><th className="num">Transactions</th><th>Dates</th></tr></thead>
              <tbody>
                {status && status.unpriced_assets.length === 0 && <tr><td colSpan={3} className="empty">Every transaction has a price.</td></tr>}
                {status?.unpriced_assets.map((a) => (
                  <tr key={a.asset_key}>
                    <td><strong>{a.asset}</strong>{a.asset_key !== a.asset && <div className="mono muted tiny">{a.asset_key}</div>}</td>
                    <td className="num">{a.events}</td>
                    <td className="nowrap small">{dateSpan(a.first_date, a.last_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </section>

          <section>
            <div className="section-head">
              <h2>Live prices</h2>
              <span className="muted small">Current Binance prices for the tickers in this organization. Shown only, not stored.</span>
              <button className="btn ghost small grow-right" disabled={busy || !status?.supported} onClick={fetchLive}>Fetch live prices</button>
            </div>
            {live && (
              <div className="table-wrap"><table className="data">
                <thead><tr><th>Asset</th><th className="num">Price ({live.currency})</th><th>Binance pair</th></tr></thead>
                <tbody>
                  {live.prices.map((p) => (
                    <tr key={p.asset}><td><strong>{p.asset}</strong></td><td className="num">{amount(p.price)}</td><td className="small muted">{p.symbol}</td></tr>
                  ))}
                  {live.failures.map((f) => (
                    <tr key={`f-${f.asset}`}><td><strong>{f.asset}</strong></td><td className="num muted">—</td><td className="small">{f.message}</td></tr>
                  ))}
                </tbody>
              </table></div>
            )}
            {live && <p className="muted tiny">As of {dateTime(live.as_of)}</p>}
          </section>
        </div>

        <section>
          <div className="section-head"><h2>Symbol mappings</h2></div>
          <p className="muted small">
            A ticker is priced as the Binance asset of the same name. Map a ticker (e.g. WETH → ETH) only after you have
            checked what it is. Tickers with lookalike characters and on-chain tokens are never priced without a mapping;
            a token is mapped by its contract, as <span className="mono">token:&lt;chain id&gt;:&lt;contract&gt;</span>.
          </p>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Asset</th><th>Binance symbol</th>{writable && <th />}</tr></thead>
            <tbody>
              {mappings.length === 0 && <tr><td colSpan={3} className="muted">No mappings.</td></tr>}
              {mappings.map((m) => (
                <tr key={m.id}>
                  <td className={m.asset.startsWith("token:") ? "mono small" : ""} style={{ wordBreak: "break-all" }}>{m.asset}</td>
                  <td><strong>{m.market_symbol}</strong></td>
                  {writable && <td className="actions-cell"><button className="btn ghost small" disabled={busy} onClick={() => deleteMapping(m)}>Remove</button></td>}
                </tr>
              ))}
            </tbody>
          </table></div>
          {writable && (
            <>
              <form className="inline-form" onSubmit={addMapping}>
                <label className="grow">Asset
                  <input value={mapAsset} onChange={(e) => setMapAsset(e.target.value)} placeholder="WETH or token:1:0x…" required maxLength={120} />
                </label>
                <label>Binance symbol
                  <input id="map-symbol" value={mapSymbol} onChange={(e) => setMapSymbol(e.target.value.toUpperCase())} placeholder="ETH"
                    required pattern="[A-Za-z0-9]{2,20}" maxLength={20} style={{ width: 110 }} />
                </label>
                <button className="btn" disabled={busy}>Add</button>
              </form>
              <p className="small" style={{ marginTop: 14 }}>
                <button className="link" disabled={busy} onClick={fromApna}>Add the mappings from my Apna SubLedger backup</button>
              </p>
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
