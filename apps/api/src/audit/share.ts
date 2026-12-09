import {
  AUDIT_VERDICTS,
  SHARE_EXPIRY_DAYS,
  SHARE_MAX_ACTIVE,
  SHARE_MAX_CLAIMS,
  SHARE_MAX_TEXT_CHARS,
  SHARE_MAX_VERDICTS_PER_CLAIM,
  capSnapshot,
  cleanDoi,
  oaKey,
  type AuditShareListItem,
  type AuditVerdict,
  type CannotCheckReason,
  type EvidenceKind,
  type SharedClaim,
  type SharedCombined,
  type SharedReport,
  type SharedVerdict,
} from "@scholar/shared";
import { sha256Hex } from "../hash";
import { oaService } from "../oa/service";
import type { EnvPick } from "../platform/env";

export { capSnapshot };

/**
 * Shared reports of the Citation Audit (design 5.5): the one place a draft's words are kept, and only when the person presses "Share". The report goes to R2 under `audit-share/`; D1 holds the link's
 * SHA-256 (never the token), the owner, the object's name and the expiry. The report is cut by `capSnapshot` before it is written, with the licence taken from the index's own record of the paper and
 * not from what the page sent.
 */

export const SHARE_PREFIX = "audit-share/";
type ShareEnv = EnvPick<"DB" | "FILES">;

const REASONS: readonly CannotCheckReason[] = ["check_failed", "weak_evidence", "allowance", "ceiling", "reference", "figure_table", "pending_too_long"];
const EVIDENCE: readonly EvidenceKind[] = ["full_text", "abstract", "unresolved"];
const COMBINED: readonly SharedCombined[] = ["together_support", "together_not_full", "some_unchecked"];
const JUDGE_VERSION = /^aj-[0-9a-f]{16}$/;
const MAX_SENTENCES_SENT = 5;
const MAX_MARKER_CHARS = 80;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = SHARE_MAX_TEXT_CHARS): string | null => (typeof v === "string" && v.trim() !== "" && v.length <= max && !v.includes("\u0000") ? v : null);

function readVerdict(v: unknown): SharedVerdict | null {
  if (!isObj(v)) return null;
  const marker = text(v.marker, MAX_MARKER_CHARS);
  if (marker === null || !(AUDIT_VERDICTS as readonly string[]).includes(v.verdict as string)) return null;
  if (v.reason !== null && !REASONS.includes(v.reason as CannotCheckReason)) return null;
  if (!EVIDENCE.includes(v.evidence as EvidenceKind)) return null;
  if (typeof v.extractionComplete !== "boolean" || typeof v.semanticUsed !== "boolean" || typeof v.retracted !== "boolean" || typeof v.fullTextAbsentAllowed !== "boolean") return null;
  if (!Number.isInteger(v.n) || (v.n as number) < 0 || (v.n as number) > 100_000) return null;
  const doi = v.doi === null ? null : cleanDoi(v.doi);
  if (v.doi !== null && !doi) return null;
  if (!Array.isArray(v.sentences) || v.sentences.length > MAX_SENTENCES_SENT) return null;
  const sentences: string[] = [];
  for (const s of v.sentences) {
    const t = text(s);
    if (t === null) return null;
    sentences.push(t);
  }
  let diff: SharedVerdict["diff"] = null;
  if (v.diff !== null) {
    if (!isObj(v.diff)) return null;
    const paper = text(v.diff.paper);
    const draft = text(v.diff.draft);
    if (paper === null || draft === null) return null;
    diff = { paper, draft };
  }
  return {
    marker,
    verdict: v.verdict as AuditVerdict,
    reason: v.reason as CannotCheckReason | null,
    evidence: v.evidence as EvidenceKind,
    extractionComplete: v.extractionComplete,
    semanticUsed: v.semanticUsed,
    n: v.n as number,
    // never what the page says: filled in from the index (`withLicences`)
    license: null,
    retracted: v.retracted,
    doi,
    sentences,
    diff,
    fullTextAbsentAllowed: v.fullTextAbsentAllowed,
  };
}

/** What the page sent, checked field by field and copied into the shape of a report (nothing else is kept); null when anything is wrong. */
export function readShareRequest(raw: unknown): { judgeVersion: string; claims: SharedClaim[] } | null {
  if (!isObj(raw) || typeof raw.judgeVersion !== "string" || !JUDGE_VERSION.test(raw.judgeVersion)) return null;
  if (!Array.isArray(raw.claims) || raw.claims.length < 1 || raw.claims.length > SHARE_MAX_CLAIMS) return null;
  const claims: SharedClaim[] = [];
  let verdicts = 0;
  for (const c of raw.claims) {
    if (!isObj(c)) return null;
    const t = text(c.text);
    if (t === null || (c.combined !== null && !COMBINED.includes(c.combined as SharedCombined))) return null;
    if (!Array.isArray(c.verdicts) || c.verdicts.length < 1 || c.verdicts.length > SHARE_MAX_VERDICTS_PER_CLAIM) return null;
    const vs: SharedVerdict[] = [];
    for (const v of c.verdicts) {
      const one = readVerdict(v);
      if (!one) return null;
      vs.push(one);
    }
    verdicts += vs.length;
    if (verdicts > SHARE_MAX_CLAIMS) return null;
    claims.push({ text: t, combined: c.combined as SharedCombined | null, verdicts: vs });
  }
  return { judgeVersion: raw.judgeVersion, claims };
}

/** Each verdict's licence from the index's record of its paper; a paper the index does not hold has none, and is treated as "other". */
export async function withLicences(env: Pick<ShareEnv, "DB">, claims: SharedClaim[]): Promise<SharedClaim[]> {
  const found = new Map<string, string | null>();
  for (const c of claims) {
    for (const v of c.verdicts) {
      if (!v.doi || found.has(v.doi)) continue;
      const key = oaKey({ doi: v.doi });
      found.set(v.doi, key ? await oaService.licenseOf(env, key) : null);
    }
  }
  return claims.map((c) => ({ ...c, verdicts: c.verdicts.map((v) => ({ ...v, license: v.doi ? (found.get(v.doi) ?? null) : null })) }));
}

const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** 32 random bytes as base64url: 43 characters. */
export function newShareToken(): string {
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(32))) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type CreateResult = { ok: true; id: string; token: string; expiresAt: string } | { ok: false; why: "limit" };

export async function createShare(env: ShareEnv, userId: string, req: { judgeVersion: string; claims: SharedClaim[] }, now: () => Date = () => new Date()): Promise<CreateResult> {
  const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_shares WHERE user_id = ?1 AND expires_at > datetime('now')").bind(userId).first<{ n: number }>();
  if ((active?.n ?? 0) >= SHARE_MAX_ACTIVE) return { ok: false, why: "limit" };

  const at = now();
  const report = capSnapshot({ v: 1, createdAt: at.toISOString(), judgeVersion: req.judgeVersion, claims: await withLicences(env, req.claims) });
  const id = hex(12);
  const token = newShareToken();
  const key = `${SHARE_PREFIX}${id}.json`;
  await env.FILES.put(key, JSON.stringify(report), { httpMetadata: { contentType: "application/json" } });
  try {
    await env.DB.prepare("INSERT INTO audit_shares (id, user_id, token_hash, r2_key, expires_at) VALUES (?1, ?2, ?3, ?4, datetime('now', ?5))")
      .bind(id, userId, await sha256Hex(token), key, `+${SHARE_EXPIRY_DAYS} days`)
      .run();
  } catch (e) {
    await env.FILES.delete(key).catch(() => {});
    throw e;
  }
  const row = await env.DB.prepare("SELECT expires_at FROM audit_shares WHERE id = ?1").bind(id).first<{ expires_at: string }>();
  return { ok: true, id, token, expiresAt: sqlIso(row!.expires_at) };
}

const sqlIso = (s: string) => new Date(`${s.replace(" ", "T")}Z`).toISOString();

export type ReadResult = { state: "ok"; report: SharedReport; expiresAt: string } | { state: "expired" } | { state: "missing" };

/** The report a link opens. A wrong token and a removed report are the same ("missing"); an expired one says so (the link was good once), and its object goes at that moment. */
export async function readShare(env: ShareEnv, token: string): Promise<ReadResult> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { state: "missing" };
  const row = await env.DB.prepare("SELECT id, r2_key, expires_at, expires_at <= datetime('now') AS gone FROM audit_shares WHERE token_hash = ?1").bind(await sha256Hex(token)).first<{ id: string; r2_key: string; expires_at: string; gone: number }>();
  if (!row) return { state: "missing" };
  if (row.gone) {
    await removeRows(env, [row]).catch(() => {});
    return { state: "expired" };
  }
  const obj = await env.FILES.get(row.r2_key);
  if (!obj) return { state: "missing" };
  return { state: "ok", report: (await obj.json()) as SharedReport, expiresAt: sqlIso(row.expires_at) };
}

type Doomed = { id: string; r2_key: string };
/** The objects first, then the rows: a row whose object is gone only costs a miss, and an object without its row could never be found again. */
async function removeRows(env: ShareEnv, rows: Doomed[]): Promise<void> {
  if (!rows.length) return;
  await env.FILES.delete(rows.map((r) => r.r2_key));
  for (let i = 0; i < rows.length; i += 50) {
    const ids = rows.slice(i, i + 50).map((r) => r.id);
    await env.DB.prepare(`DELETE FROM audit_shares WHERE id IN (${ids.map((_, k) => `?${k + 1}`).join(",")})`).bind(...ids).run();
  }
}

export async function listShares(db: D1Database, userId: string): Promise<AuditShareListItem[]> {
  const rows = await db.prepare("SELECT id, created_at, expires_at FROM audit_shares WHERE user_id = ?1 AND expires_at > datetime('now') ORDER BY created_at DESC").bind(userId).all<{ id: string; created_at: string; expires_at: string }>();
  return rows.results.map((r) => ({ id: r.id, createdAt: sqlIso(r.created_at), expiresAt: sqlIso(r.expires_at) }));
}

/** The person ends one of their links: the object and the row go. False when it is not theirs (or not there). */
export async function deleteShare(env: ShareEnv, userId: string, id: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT id, r2_key FROM audit_shares WHERE id = ?1 AND user_id = ?2").bind(id, userId).first<Doomed>();
  if (!row) return false;
  await removeRows(env, [row]);
  return true;
}

/** Every report of an account, for its erasure. */
export async function deleteSharesOf(env: ShareEnv, userId: string): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await env.DB.prepare("SELECT id, r2_key FROM audit_shares WHERE user_id = ?1 LIMIT 100").bind(userId).all<Doomed>();
    if (!rows.results.length) return total;
    await removeRows(env, rows.results);
    total += rows.results.length;
  }
}

/** Reports a week past their expiry (the link answers "expired" for that week), a night's worth at a time. */
export async function purgeExpiredShares(env: ShareEnv, limit = 200): Promise<number> {
  const rows = await env.DB.prepare("SELECT id, r2_key FROM audit_shares WHERE expires_at < datetime('now', '-7 days') LIMIT ?1").bind(limit).all<Doomed>();
  await removeRows(env, rows.results);
  return rows.results.length;
}
