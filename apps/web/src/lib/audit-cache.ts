import type { AuditResult } from "@scholar/shared";
import { idbGet, idbSet } from "./idb";

/**
 * The Citation Audit's verdict cache (design 5.2 step 8). It lives in this browser only (IndexedDB), never on the server: clearing the browser's data clears it, which is accepted. A verdict is found
 * again only for the same claim, the same paper, the same version of that paper's text and the same judge version, so a changed judge or a re-read paper is a miss and the check runs again. A cache
 * hit takes no allowance and asks no model. Only verdicts are kept: a "could not check" is about the moment (an allowance, a failed call) and is asked again.
 */

export type CachedResult = { result: AuditResult; /** whether the "whole text" wording could be shown when it was made (the page asks the server again on every visit; this is what it said) */ fullTextAbsentAllowed: boolean };
export type AuditCache = {
  get(key: string): Promise<CachedResult | null>;
  set(key: string, value: CachedResult): Promise<void>;
};

/** A cached verdict is trusted for a week: a paper can be retracted or its text replaced without the page hearing of it before then. */
export const CACHE_TTL_MS = 7 * 24 * 3600_000;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** sha-256 of the claim as the person wrote it (whitespace made even), so the draft's words are not the key itself. */
export async function claimHash(claim: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(claim.replace(/\s+/g, " ").trim())));
}

export async function auditCacheKey(claim: string, doi: string, textVersion: string, judgeVersion: string): Promise<string> {
  return `${await claimHash(claim)}|${doi.toLowerCase()}|${textVersion}|${judgeVersion}`;
}

const VERDICTS = new Set(["support", "overstated", "ulta", "nahi_mila"]);
/** Does a verdict belong in the cache? Not a "could not check". */
export const cacheable = (r: AuditResult): boolean => VERDICTS.has(r.verdict);

type Stored = { at: number; value: CachedResult };

/** The cache in this browser's IndexedDB. Every call can fail (a private window, a full disk): it then reads nothing and keeps nothing, and the audit runs as if it were empty. */
export function idbAuditCache(now: () => number = Date.now): AuditCache {
  return {
    async get(key) {
      const s = await idbGet<Stored>(key, "audit");
      if (!s || typeof s.at !== "number" || now() - s.at > CACHE_TTL_MS || !s.value?.result || !VERDICTS.has(s.value.result.verdict)) return null;
      return s.value;
    },
    async set(key, value) {
      if (!cacheable(value.result)) return;
      await idbSet(key, { at: now(), value } satisfies Stored, "audit");
    },
  };
}
