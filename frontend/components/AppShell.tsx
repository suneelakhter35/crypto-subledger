"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";
import type { Organization, User } from "../lib/types";
import { signOut } from "./session";

export function AppShell({
  user, org, children,
}: { user: User | null; org?: Organization | null; children: ReactNode }) {
  const path = usePathname();
  const base = org ? `/orgs/${org.id}` : null;
  return (
    <div className="app">
      <header className="appbar">
        <Link href="/" className="brand"><span className="mark">CS</span><strong>Crypto SubLedger</strong></Link>
        {org && (
          <>
            <span className="crumb">/</span>
            <span className="org-name">{org.name}</span>
            <span className="role-pill">{org.role}</span>
            <nav className="tabs">
              <Link className={path === base ? "active" : ""} href={base!}>Sources</Link>
              <Link className={path === `${base}/review` ? "active" : ""} href={`${base}/review`}>Review</Link>
              <Link className={path === `${base}/pricing` ? "active" : ""} href={`${base}/pricing`}>Pricing</Link>
            </nav>
          </>
        )}
        <div className="appbar-right">
          {user && <span className="muted small">{user.email}</span>}
          {user && <button className="btn ghost small" onClick={signOut}>Sign out</button>}
        </div>
      </header>
      <main className="content">{children}</main>
    </div>
  );
}

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Messages render at the top of the page; bring them into view when they appear or change.
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest" }); }, [children]);
  return <div ref={ref} className={`notice ${kind}`} role={kind === "error" ? "alert" : "status"}>{children}</div>;
}
