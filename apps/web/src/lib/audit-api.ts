import type { AuditFlagRequest, AuditPeek, AuditResult, AuditShareListItem, AuditShareReply, AuditShareRequest, AuditStatus, AuditVerdict, SharedReport } from "@scholar/shared";
import { ApiError, api, send } from "./api/client";

/** What the audit's routes answer (apps/api/src/audit/routes.ts). The orchestration (audit-run.ts) takes these as a port, so it is tested without a network. */
export type ClaimSpan = { start: number; end: number; markerIdx: number[] };
export type CheckReply = (AuditResult & { fullTextAbsentAllowed: boolean }) | { pending: true; retryAfterMs: number };
export type CombinePart = { reference: string; sentenceIdx: number[]; verdict: AuditVerdict };
export type CombineLine = "together_support" | "together_not_full" | "some_unchecked";

export type AuditApi = {
  claims(paragraph: string, markers: { start: number; end: number }[], signal?: AbortSignal): Promise<ClaimSpan[]>;
  paper(reference: string, signal?: AbortSignal): Promise<AuditPeek>;
  check(claim: string, reference: string, signal?: AbortSignal): Promise<CheckReply>;
  combine(claim: string, parts: CombinePart[], signal?: AbortSignal): Promise<{ line: CombineLine }>;
};

const BASE = "/api/v1/audit";

export const auditApi: AuditApi = {
  claims: async (paragraph, markers, signal) => (await api<{ claims: ClaimSpan[] }>(`${BASE}/claims`, { method: "POST", json: { paragraph, markers }, signal, fallback: "The paragraph could not be read" })).claims,
  paper: (reference, signal) => api<AuditPeek>(`${BASE}/paper`, { method: "POST", json: { reference }, signal, fallback: "The reference could not be looked up" }),
  check: (claim, reference, signal) => api<CheckReply>(`${BASE}/check`, { method: "POST", json: { claim, reference }, signal, fallback: "The citation could not be checked" }),
  combine: (claim, parts, signal) => api<{ line: CombineLine }>(`${BASE}/combine`, { method: "POST", json: { claim, parts }, signal, fallback: "The citations could not be checked together" }),
};

/** The audit's status for this account, or null when it is not available to them (off, not on the list, or signed out): the page then shows nothing of it. */
export async function fetchAuditStatus(signal?: AbortSignal): Promise<AuditStatus | null> {
  try {
    return await api<AuditStatus>(`${BASE}/status`, { signal });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 401)) return null;
    return null;
  }
}

/** "This verdict is wrong". The default report is the verdict and its paper; the person's words are in it only when they chose to send them. */
export const sendAuditFlag = (req: AuditFlagRequest): Promise<{ ok: true }> => api(`${BASE}/flag`, { method: "POST", json: req, fallback: "The report could not be sent" });

/** Shared reports (design 5.5). Sharing is the one time the draft's words go to be kept; the page says so first. */
export const shareAuditReport = (req: AuditShareRequest): Promise<AuditShareReply> => api(`${BASE}/share`, { method: "POST", json: req, fallback: "The report could not be shared" });
export const listAuditShares = async (): Promise<AuditShareListItem[]> => (await api<{ shares: AuditShareListItem[] }>(`${BASE}/shares`)).shares;
export const endAuditShare = async (id: string): Promise<void> => void (await send(`${BASE}/share/${id}`, { method: "DELETE" }));
/** A shared report by its link: no sign-in, and no cookie is sent. */
export const fetchSharedReport = (token: string, signal?: AbortSignal): Promise<{ report: SharedReport; expiresAt: string }> =>
  api(`${BASE}/shared/${token}`, { credentials: "omit", signal, fallback: "This report could not be opened" });
