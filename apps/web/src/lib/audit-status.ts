import { useEffect, useSyncExternalStore } from "react";
import type { AuditStatus } from "@scholar/shared";
import { fetchAuditStatus } from "./audit-api";
import { getAuthState, subscribeAuth } from "./auth";

/**
 * Whether the Citation Audit is available to this person (design 5.2: the page learns it from the server, so a switch that is off draws nothing: no rail item, no page content).
 * Asked once per sign-in; null until answered and whenever the audit is not on for this account.
 */
type Snapshot = { loaded: boolean; status: AuditStatus | null };
let snap: Snapshot = { loaded: false, status: null };
let askedFor: string | null = null;
const listeners = new Set<() => void>();
const set = (next: Snapshot) => {
  snap = next;
  listeners.forEach((l) => l());
};

export function refreshAuditStatus(): void {
  const user = getAuthState().user;
  if (!user) {
    askedFor = null;
    if (snap.loaded || snap.status) set({ loaded: false, status: null });
    return;
  }
  if (askedFor === user.id) return;
  askedFor = user.id;
  void fetchAuditStatus().then((status) => {
    if (askedFor === user.id) set({ loaded: true, status });
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useAuditStatus(): Snapshot {
  useEffect(() => {
    refreshAuditStatus();
    return subscribeAuth(refreshAuditStatus);
  }, []);
  return useSyncExternalStore(subscribe, () => snap, () => snap);
}
