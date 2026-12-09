import { AUDIT_CAP, findMarkers, parseReferenceList, type AuditResult, type CannotCheckReason, type EvidenceKind, type Marker, type RefEntry } from "@scholar/shared";
import { ApiError } from "./api/client";
import type { AuditApi, CheckReply, CombineLine } from "./audit-api";
import { auditCacheKey, cacheable, type AuditCache } from "./audit-cache";

/**
 * The Citation Audit, run by the page (design 5.2): the server answers each request and keeps nothing, so this file is where the work is ordered. Steps: find the markers and the references they
 * point at (here, nothing sent); ask the server for the claim sentences; then check each citation, at most three at once, polling a paper that is still being read; then, for a claim that cites
 * several papers, ask once whether they support it together. A verdict is shown only when it is final: never while a paper is still being read, never before the server's gate has been applied.
 * A verdict found in the browser's cache costs nothing and asks no model.
 */

export const CONCURRENCY = 3;
/** Waits between asking again about a paper that is still being read, then every 8 s, up to this total. */
export const POLL_SCHEDULE_MS = [2000, 4000, 8000];
export const POLL_BUDGET_MS = 60_000;
export const MAX_PARAGRAPH_CHARS = 8000;
export const MAX_MARKERS = 60;

export type AuditInput = { paragraph: string; references: string };

/** Why the audit could not start, in a word the page turns into a sentence. */
export class AuditInputError extends Error {
  constructor(readonly why: "empty" | "too_long" | "no_references" | "no_markers" | "too_many_markers") {
    super(why);
    this.name = "AuditInputError";
  }
}
/** The server refused the whole run (signed out, privacy note not read, audit off, accuracy gate closed): nothing more is asked. */
export class AuditStop extends Error {
  constructor(readonly why: "signin" | "ack" | "off" | "gate" | "claims_failed", readonly detail?: string) {
    super(why);
    this.name = "AuditStop";
  }
}

/** One citation of the draft: a claim sentence and one reference it cites. */
export type AuditItem = {
  id: number;
  /** Which claim sentence (several items share one when it cites several papers). */
  claimIdx: number;
  claim: string;
  /** The marker as written, "[3]" or "(Sharma et al., 2021)". */
  marker: string;
  /** The reference this marker points at, or null when it points at none or at several. */
  refKey: string | null;
  reference: string | null;
  /** The references a marker could mean, when it fits several: the person picks one. */
  candidates: { key: string; text: string }[];
  /** "run" will be checked; "over_cap" waits for the person to choose it; "no_reference" was not matched to one reference. */
  plan: "run" | "over_cap" | "no_reference";
};
export type AuditPlan = { claims: { text: string; itemIds: number[] }[]; items: AuditItem[]; scheduled: number };

export type ResultInfo = { cached: boolean; fullTextAbsentAllowed: boolean };
export type AuditOptions = {
  /** The judge version the server runs (GET /status): part of the cache key. */
  judgeVersion: string;
  cap?: number;
  concurrency?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onPlan?: (plan: AuditPlan) => void;
  onProgress?: (done: number, total: number) => void;
  onCombined?: (claimIdx: number, line: CombineLine) => void;
  onInfo?: (itemId: number, info: ResultInfo) => void;
};

const realSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** A "could not check" the page makes itself (nothing reached a verdict), in the shape the server uses. */
export function cannotCheck(reason: CannotCheckReason, judgeVersion: string, evidence: EvidenceKind = "unresolved", trace = reason): AuditResult {
  return { verdict: "cannot_check", reason, evidence, extractionComplete: true, semanticUsed: false, sentences: [], diff: null, n: 0, scored: 0, license: null, retracted: false, judgeVersion, trace, paper: null };
}

/** The claims, the markers and the references of an input, before anything is asked of the server. */
export function readInput(input: AuditInput): { entries: RefEntry[]; markers: Marker[] } {
  if (!input.paragraph.trim() || !input.references.trim()) throw new AuditInputError("empty");
  if (input.paragraph.length > MAX_PARAGRAPH_CHARS) throw new AuditInputError("too_long");
  const entries = parseReferenceList(input.references);
  if (entries.length === 0) throw new AuditInputError("no_references");
  const markers = findMarkers(input.paragraph, entries);
  if (markers.length === 0) throw new AuditInputError("no_markers");
  if (markers.length > MAX_MARKERS) throw new AuditInputError("too_many_markers");
  return { entries, markers };
}

/** The citations to check, in reading order; the first `cap` that point at one reference are scheduled, the rest wait to be chosen. */
export function planItems(paragraph: string, entries: readonly RefEntry[], markers: readonly Marker[], spans: readonly { start: number; end: number; markerIdx: number[] }[], cap: number): AuditPlan {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const items: AuditItem[] = [];
  const claims: AuditPlan["claims"] = [];
  let scheduled = 0;
  for (const [claimIdx, span] of spans.entries()) {
    const text = paragraph.slice(span.start, span.end);
    const ids: number[] = [];
    const seen = new Set<string>();
    for (const mi of span.markerIdx) {
      const m = markers[mi];
      if (!m) continue;
      const marker = paragraph.slice(m.start, m.end);
      const refs = m.unmatched ? [] : m.ambiguous ? [] : m.refs;
      if (refs.length === 0) {
        const candidates = m.ambiguous ? m.refs.flatMap((k) => (byKey.get(k) ? [{ key: k, text: byKey.get(k)!.text }] : [])) : [];
        ids.push(items.length);
        items.push({ id: items.length, claimIdx, claim: text, marker, refKey: null, reference: null, candidates, plan: "no_reference" });
        continue;
      }
      for (const key of refs) {
        if (seen.has(key)) continue;
        seen.add(key);
        const e = byKey.get(key);
        if (!e) continue;
        const plan = scheduled < cap ? "run" : "over_cap";
        if (plan === "run") scheduled++;
        ids.push(items.length);
        items.push({ id: items.length, claimIdx, claim: text, marker, refKey: key, reference: e.text, candidates: [], plan });
      }
    }
    claims.push({ text, itemIds: ids });
  }
  return { claims, items, scheduled };
}

const fatalOf = (e: unknown): AuditStop | null => {
  if (!(e instanceof ApiError)) return null;
  if (e.status === 401) return new AuditStop("signin");
  if (e.type === "privacy_ack_required") return new AuditStop("ack");
  if (e.type === "audit_gate") return new AuditStop("gate");
  if (e.status === 404) return new AuditStop("off");
  return null;
};

/** Checks one citation to its final verdict: from the cache, or by asking the server and asking again while the paper is being read. */
export async function checkItem(item: AuditItem, api: AuditApi, cache: AuditCache, o: AuditOptions): Promise<{ result: AuditResult; info: ResultInfo }> {
  const sleep = o.sleep ?? realSleep;
  const reference = item.reference!;
  const failed = () => ({ result: cannotCheck("check_failed", o.judgeVersion), info: { cached: false, fullTextAbsentAllowed: false } });

  // the cache, by the paper this reference names and the version of its text that is read now (no model is asked for this)
  let key: string | null = null;
  try {
    const peek = await api.paper(reference, o.signal);
    if (peek.doi) {
      key = await auditCacheKey(item.claim, peek.doi, peek.textVersion ?? "none", o.judgeVersion);
      const hit = await cache.get(key);
      if (hit) return { result: hit.result, info: { cached: true, fullTextAbsentAllowed: hit.fullTextAbsentAllowed } };
    }
  } catch (e) {
    const stop = fatalOf(e);
    if (stop) throw stop;
    // a lookup that failed only means no cache this time
  }

  let waited = 0;
  let polls = 0;
  let rateRetries = 0;
  for (;;) {
    if (o.signal?.aborted) return failed();
    let reply: CheckReply;
    try {
      reply = await api.check(item.claim, reference, o.signal);
    } catch (e) {
      const stop = fatalOf(e);
      if (stop) throw stop;
      if (e instanceof ApiError && e.status === 429 && rateRetries < 2) {
        rateRetries++;
        await sleep(Math.min(30, Number(e.retryAfter) || 10) * 1000, o.signal);
        continue;
      }
      return failed();
    }
    if (!("pending" in reply)) {
      const { fullTextAbsentAllowed, ...result } = reply;
      // stored under the paper and text version the verdict was really made from
      if (result.paper && cacheable(result)) {
        await cache.set(await auditCacheKey(item.claim, result.paper.doi, result.paper.textVersion, result.judgeVersion), { result, fullTextAbsentAllowed }).catch(() => {});
      }
      return { result, info: { cached: false, fullTextAbsentAllowed } };
    }
    const wait = POLL_SCHEDULE_MS[Math.min(polls, POLL_SCHEDULE_MS.length - 1)]!;
    if (waited + wait > POLL_BUDGET_MS) return { result: cannotCheck("pending_too_long", o.judgeVersion), info: { cached: false, fullTextAbsentAllowed: false } };
    await sleep(wait, o.signal);
    waited += wait;
    polls++;
  }
}

/** What a claim that cites several papers says together. Parts that were not all checked, or that found nothing or speak against the claim, are decided here by the server's own rule; only the rest ask. */
export async function combinedLine(api: AuditApi, claim: string, parts: { reference: string; result: AuditResult | null }[], signal?: AbortSignal): Promise<CombineLine> {
  if (parts.some((p) => !p.result || p.result.verdict === "cannot_check")) return "some_unchecked";
  if (parts.some((p) => p.result!.verdict === "nahi_mila" || p.result!.verdict === "ulta")) return "together_not_full";
  if (parts.some((p) => p.result!.sentences.length === 0)) return "some_unchecked";
  try {
    return (await api.combine(claim, parts.map((p) => ({ reference: p.reference, sentenceIdx: p.result!.sentences.map((s) => s.idx).slice(0, 6), verdict: p.result!.verdict })), signal)).line;
  } catch {
    return "some_unchecked";
  }
}

/**
 * Runs the audit. `onResult(i, r)` is called once per citation with its final verdict, in the order they finish; the plan, progress and combined lines come through `opts`.
 * Rejects with AuditInputError (before anything is asked) or AuditStop (the server refused the run); an aborted run just stops.
 */
export async function runAudit(input: AuditInput, api: AuditApi, cache: AuditCache, onResult: (i: number, r: AuditResult) => void, opts: AuditOptions): Promise<void> {
  const { entries, markers } = readInput(input);
  let spans;
  try {
    spans = await api.claims(input.paragraph, markers.map((m) => ({ start: m.start, end: m.end })), opts.signal);
  } catch (e) {
    const stop = fatalOf(e);
    if (stop) throw stop;
    if (opts.signal?.aborted) return;
    throw new AuditStop("claims_failed", e instanceof ApiError ? e.title : undefined);
  }
  const plan = planItems(input.paragraph, entries, markers, spans, opts.cap ?? AUDIT_CAP);
  opts.onPlan?.(plan);

  const results = new Map<number, AuditResult>();
  const finish = (id: number, result: AuditResult, info: ResultInfo) => {
    results.set(id, result);
    opts.onInfo?.(id, info);
    onResult(id, result);
  };
  // citations that point at no single reference are final at once: "could not check (reference)"
  for (const it of plan.items) if (it.plan === "no_reference") finish(it.id, cannotCheck("reference", opts.judgeVersion), { cached: false, fullTextAbsentAllowed: false });

  const queue = plan.items.filter((i) => i.plan === "run");
  let done = 0;
  opts.onProgress?.(0, plan.scheduled);
  let fatal: AuditStop | null = null;
  const worker = async () => {
    for (;;) {
      if (fatal || opts.signal?.aborted) return;
      const it = queue.shift();
      if (!it) return;
      try {
        const { result, info } = await checkItem(it, api, cache, opts);
        if (opts.signal?.aborted) return;
        finish(it.id, result, info);
        opts.onProgress?.(++done, plan.scheduled);
      } catch (e) {
        if (e instanceof AuditStop) fatal = e;
        else throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? CONCURRENCY, queue.length) }, worker));
  if (fatal) throw fatal;
  if (opts.signal?.aborted) return;

  // a claim that cites several papers: one line for all of them
  for (const [claimIdx, c] of plan.claims.entries()) {
    if (c.itemIds.length < 2) continue;
    const parts = c.itemIds.map((id) => ({ reference: plan.items[id]!.reference ?? "", result: results.get(id) ?? null }));
    const line = plan.items.some((it) => c.itemIds.includes(it.id) && it.plan === "over_cap") ? "some_unchecked" : await combinedLine(api, c.text, parts, opts.signal);
    opts.onCombined?.(claimIdx, line);
  }
}
