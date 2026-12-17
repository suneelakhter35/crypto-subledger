"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, getToken, setToken } from "../lib/api";
import type { Organization, User } from "../lib/types";

/** Loads the signed-in user, sending visitors without a token to /login. */
export function useUser(): User | null {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<User>("/auth/me").then(setUser).catch(() => router.replace("/login"));
  }, [router]);
  return user;
}

export function useOrganization(orgId: string) {
  const [org, setOrg] = useState<Organization | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!getToken()) return;
    api<Organization>(`/organizations/${orgId}`).then(setOrg).catch((e: Error) => setError(e.message));
  }, [orgId]);
  return { org, error };
}

export async function signOut() {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {
    /* token may already be invalid */
  }
  setToken(null);
  window.location.href = "/login";
}

export const canWrite = (org: Organization | null) => !!org && org.role !== "viewer";
