"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { ApnaImport } from "../components/ApnaImport";
import { AppShell, Notice } from "../components/AppShell";
import { useUser } from "../components/session";
import { api } from "../lib/api";
import type { Organization } from "../lib/types";

export default function OrganizationsPage() {
  const user = useUser();
  const [orgs, setOrgs] = useState<Organization[] | null>(null);
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [error, setError] = useState<string | null>(null);

  const load = () => api<Organization[]>("/organizations").then(setOrgs).catch((e: Error) => setError(e.message));
  useEffect(() => { if (user) load(); }, [user]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/organizations", { method: "POST", json: { name, functional_currency: currency } });
      setName("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <AppShell user={user}>
      <h1>Organizations</h1>
      {error && <Notice kind="error">{error}</Notice>}
      {orgs === null ? <p className="muted">Loading…</p> : orgs.length === 0 ? (
        <p className="muted">You are not a member of any organization yet. Create one below.</p>
      ) : (
        <div className="cards">
          {orgs.map((o) => (
            <Link key={o.id} className="panel card-link" href={`/orgs/${o.id}`}>
              <strong>{o.name}</strong>
              <span className="muted small">{o.functional_currency} · {o.role}</span>
            </Link>
          ))}
        </div>
      )}
      <form className="panel inline-form" onSubmit={create}>
        <h2>New organization</h2>
        <label>Name<input required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Currency<input required pattern="[A-Za-z]{3}" maxLength={3} size={4} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></label>
        <button className="btn">Create</button>
      </form>
      {orgs !== null && <ApnaImport orgs={orgs} onImported={load} />}
    </AppShell>
  );
}
