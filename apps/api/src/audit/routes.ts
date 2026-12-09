import { Hono } from "hono";
import { SHARE_MAX_ACTIVE } from "@scholar/shared";
import { requireUser, type Door } from "../auth/service";
import { AUDIT_CAP, AUDIT_DAILY, AUDIT_FLAG_CATEGORIES, AUDIT_VERDICTS, cleanDoi, oaKey, type AuditFlagCategory, type AuditPeek, type AuditStatus, type AuditStatusReply, type AuditVerdict, type EvidenceKind } from "@scholar/shared";
import { oaService } from "../oa/service";
import { allows } from "../ratelimit";
import { readReference, verifyReferenceService } from "../references/service";
import { flag } from "../platform/switches";
import { AUDIT_JUDGE_VERSION } from "./judge";
import { readJson } from "../platform/http/body";
import { depsOf } from "../platform/deps";
import type { HonoEnv } from "../platform/env";
import { PROFILES, modelFor } from "../platform/llm/profiles";
import { deny } from "../problem";
import { ClaimSpanError, MAX_MARKERS, MAX_PARAGRAPH_CHARS, extractClaimSpans, type Span } from "./claims";
import { auditOnFor, auditSwitchedOn } from "./flag";
import { checkCitation } from "./check";
import { MAX_PARTS, MAX_SENTENCES_PER_PART, MIN_PARTS, combineCitations, type CombinePart } from "./combine";
import { dailyCeilingUsd } from "./allowance";
import { readGate } from "./gate";
import { createShare, deleteShare, listShares, readShare, readShareRequest } from "./share";

/**
 * The Citation Audit's stateless routes (design 5.2): the browser orchestrates, the server answers each request and keeps nothing of it. A request's text (the paragraph, a claim) is never logged
 * and never stored here: no route of this file writes a log line with it, and the error paths answer with fixed words.
 */
export const auditRoutes = new Hono<HonoEnv>();

const DOOR: Door = { signIn: "Sign in to check citations", ack: { title: "Please read how your text is handled first", detail: "A short note appears before you check a draft." } };
/** The body of the claims request: a paragraph and its markers' places is a few KB; this is the room for the largest paragraph and a full marker list. */
const MAX_BODY_BYTES = 64 * 1024;

const notFound = (c: Parameters<typeof deny>[0]) => deny(c, 404, "not_found", "Not found");

// While the audit is off none of it exists, for anybody, signed in or not. The one exception is /status: every signed-in page load asks it, and a 404 there is an error in every visitor's console,
// so it answers `{ on: false }` (a 200 that says nothing but "not for you") and the rest stay 404.
auditRoutes.use("*", async (c, next) => {
  if (c.req.path.endsWith("/audit/status")) return next();
  if (!(await auditSwitchedOn(c.env))) return notFound(c);
  await next();
});

/** A list of `{ start, end }` that are whole numbers inside the paragraph, in order, not overlapping: the places of the markers the page found. */
function readMarkers(raw: unknown, length: number): Span[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_MARKERS) return null;
  const out: Span[] = [];
  let last = 0;
  for (const m of raw) {
    const s = (m as { start?: unknown } | null)?.start;
    const e = (m as { end?: unknown } | null)?.end;
    if (!Number.isInteger(s) || !Number.isInteger(e) || (s as number) < last || (e as number) <= (s as number) || (e as number) > length) return null;
    out.push({ start: s as number, end: e as number });
    last = e as number;
  }
  return out;
}

auditRoutes.post("/claims", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);

  const read = await readJson(c, MAX_BODY_BYTES);
  if (read.tooLarge) return deny(c, 413, "too_big", "That paragraph is too long", `Send at most ${MAX_PARAGRAPH_CHARS} characters at a time.`);
  const body = read.value as { paragraph?: unknown; markers?: unknown } | null;
  const paragraph = typeof body?.paragraph === "string" ? body.paragraph : null;
  if (paragraph === null || !paragraph.trim()) return deny(c, 400, "invalid_request", "Send a paragraph", "Send { paragraph: string, markers: { start, end }[] }.");
  if (paragraph.length > MAX_PARAGRAPH_CHARS) return deny(c, 413, "too_big", "That paragraph is too long", `Send at most ${MAX_PARAGRAPH_CHARS} characters at a time.`);
  const markers = readMarkers(body?.markers, paragraph.length);
  if (!markers) return deny(c, 400, "invalid_request", "The markers do not fit the paragraph", `Send up to ${MAX_MARKERS} markers as { start, end } inside the paragraph, in order.`);

  try {
    const claims = await extractClaimSpans(paragraph, markers, modelFor(depsOf(c), PROFILES.auditClaims, door.user.id));
    return c.json({ claims });
  } catch (e) {
    // fixed words only: the error of a model call can hold the paragraph
    if (e instanceof ClaimSpanError) return deny(c, 502, "ai_failed", "The AI service could not read the paragraph just now", "Please try again in a moment.");
    // by the error's name only. The shared helper (docs/qa describeAskError) logs the attempts of a failed call, which can echo what was sent; nothing of this route does
    const name = e instanceof Error ? e.name : "";
    if (name === "QuotaError") return deny(c, 429, "quota", "You have used today's AI allowance", e instanceof Error ? e.message : undefined);
    if (name === "NoRouteError") return deny(c, 503, "ai_unavailable", "Checking is unavailable right now");
    return deny(c, 502, "ai_failed", "The AI service could not read the paragraph just now", "Please try again in a moment.");
  }
});

/** The paper a reference names: only when the reference check verified it to be that paper (a near miss, "mismatch", is a different paper). Only the reference's own words leave for the public sources. */
async function resolveReference(env: Parameters<typeof verifyReferenceService>[0], text: string): Promise<{ ref: { doi: string }; retracted: boolean } | null> {
  const { result } = await verifyReferenceService(env, text);
  const doi = result.status === "verified" ? result.match?.doi : null;
  return doi ? { ref: { doi }, retracted: result.retracted === true } : null;
}

/** The longest claim a check takes: a sentence or two. The browser sends the span it got from /claims. */
const MAX_CLAIM_CHARS = 1500;
const MAX_CHECK_BODY_BYTES = 16 * 1024;

/**
 * One citation: { claim, reference } -> a verdict, or { pending: true, retryAfterMs } while the paper is being read (the browser asks again). Stateless: nothing of the claim or the reference is
 * stored, logged, or sent anywhere but to the private model; only the reference's own words go to the public literature services, as in "Check references". 503 `audit_gate` until the
 * accuracy gate has passed for the judge version that is running (gate.ts).
 */
auditRoutes.post("/check", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  const user = door.user;
  if (!(await auditOnFor(c.env, user.id))) return notFound(c);

  const gate = await readGate(c.env, AUDIT_JUDGE_VERSION);
  if (!gate.open) return deny(c, 503, "audit_gate", "Citation checking is not open yet", "It opens when its accuracy has been measured. Please try again later.");

  // a flood stops here, per account (the day's allowance is the other limit: allowance.ts)
  if (c.env.AUDIT_LIMITER && !(await allows(c.env.AUDIT_LIMITER, `u:${user.id}`))) {
    c.header("Retry-After", "60");
    return deny(c, 429, "rate_limited", "Too many citations at once", "Please wait a minute and try again.");
  }

  const read = await readJson(c, MAX_CHECK_BODY_BYTES);
  if (read.tooLarge) return deny(c, 413, "too_big", "That is too long to check", `A claim may be ${MAX_CLAIM_CHARS} characters.`);
  const body = read.value as { claim?: unknown; reference?: unknown } | null;
  const claim = typeof body?.claim === "string" ? body.claim.replace(/\s+/g, " ").trim() : "";
  if (claim.length < 3) return deny(c, 400, "invalid_request", "Send the claim to check", "Send { claim: string, reference: string }.");
  if (claim.length > MAX_CLAIM_CHARS) return deny(c, 413, "too_big", "That claim is too long", `A claim may be ${MAX_CLAIM_CHARS} characters.`);
  const ref = readReference(body?.reference);
  if (!ref.ok) return deny(c, 400, "invalid_request", ref.why === "empty" ? "Send the reference" : "That reference is too long", "Send one reference entry at a time.");

  const deps = depsOf(c);
  try {
    const out = await checkCitation(
      {
        db: c.env.DB,
        userId: user.id,
        day: new Date().toISOString().slice(0, 10),
        resolveReference: (text) => resolveReference(c.env, text),
        readPaper: (paperRef, key) => oaService.readPaperForCheck(c.env, { userId: user.id, ref: paperRef, key, deps }),
        embed: deps.embedder ?? null,
        judge: modelFor(deps, PROFILES.auditJudge, user.id, c.req.raw.signal),
        direction: modelFor(deps, PROFILES.auditDirection, user.id, c.req.raw.signal),
        gate,
        ceilingUsd: dailyCeilingUsd(c.env),
        signal: c.req.raw.signal,
      },
      { claim, reference: ref.text },
    );
    if ("pending" in out) return c.json(out);
    // whether the wording "not found in the whole text of the paper" may be shown (design 5.3): only after the retrieval-recall gate passed and the owner switched it on
    const fullTextAbsentAllowed = (await flag(c.env, "AUDIT_FULL_TEXT_ABSENT")).position === "on";
    return c.json({ ...out, fullTextAbsentAllowed });
  } catch (e) {
    // by the error's name only: the text of an error can hold the claim
    console.error(JSON.stringify({ level: "error", msg: "audit_check_failed", error: e instanceof Error ? e.name : "unknown" }));
    return deny(c, 502, "check_failed", "That citation could not be checked just now", "Please try again in a moment.");
  }
});

/** The parts of a combine request, or null: 2 to 6 parts, each a reference to check, up to 6 sentence ids, and the verdict the single check gave. */
function readParts(raw: unknown): CombinePart[] | null {
  if (!Array.isArray(raw) || raw.length < MIN_PARTS || raw.length > MAX_PARTS) return null;
  const out: CombinePart[] = [];
  for (const p of raw) {
    const o = (p ?? {}) as { reference?: unknown; sentenceIdx?: unknown; verdict?: unknown };
    const ref = readReference(o.reference);
    if (!ref.ok) return null;
    if (!Array.isArray(o.sentenceIdx) || o.sentenceIdx.length > MAX_SENTENCES_PER_PART || !o.sentenceIdx.every((i) => Number.isInteger(i) && i >= 0 && i <= 100_000)) return null;
    if (typeof o.verdict !== "string" || !(AUDIT_VERDICTS as readonly string[]).includes(o.verdict)) return null;
    out.push({ reference: ref.text, sentenceIdx: o.sentenceIdx as number[], verdict: o.verdict as AuditVerdict });
  }
  return out;
}

/**
 * A claim that cites several papers: do they together support all of it? { claim, parts: [{ reference, sentenceIdx, verdict }] } -> { line }. The sentences are fetched again from the public
 * papers by their ids; the claim is sent to the private model only. It takes no allowance (each part was counted when it was checked) but stops at the day's ceiling.
 */
auditRoutes.post("/combine", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  const user = door.user;
  if (!(await auditOnFor(c.env, user.id))) return notFound(c);

  const gate = await readGate(c.env, AUDIT_JUDGE_VERSION);
  if (!gate.open) return deny(c, 503, "audit_gate", "Citation checking is not open yet", "It opens when its accuracy has been measured. Please try again later.");
  if (c.env.AUDIT_LIMITER && !(await allows(c.env.AUDIT_LIMITER, `u:${user.id}`))) {
    c.header("Retry-After", "60");
    return deny(c, 429, "rate_limited", "Too many citations at once", "Please wait a minute and try again.");
  }

  const read = await readJson(c, MAX_CHECK_BODY_BYTES * 2);
  if (read.tooLarge) return deny(c, 413, "too_big", "That is too long to check", `A claim may be ${MAX_CLAIM_CHARS} characters.`);
  const body = read.value as { claim?: unknown; parts?: unknown } | null;
  const claim = typeof body?.claim === "string" ? body.claim.replace(/\s+/g, " ").trim() : "";
  if (claim.length < 3) return deny(c, 400, "invalid_request", "Send the claim to check", "Send { claim: string, parts: { reference, sentenceIdx, verdict }[] }.");
  if (claim.length > MAX_CLAIM_CHARS) return deny(c, 413, "too_big", "That claim is too long", `A claim may be ${MAX_CLAIM_CHARS} characters.`);
  const parts = readParts(body?.parts);
  if (!parts) return deny(c, 400, "invalid_request", "The parts do not fit", `Send ${MIN_PARTS} to ${MAX_PARTS} parts, each with a reference, up to ${MAX_SENTENCES_PER_PART} sentence ids and a verdict.`);

  const deps = depsOf(c);
  try {
    const out = await combineCitations(
      {
        db: c.env.DB,
        day: new Date().toISOString().slice(0, 10),
        ceilingUsd: dailyCeilingUsd(c.env),
        resolveReference: (text) => resolveReference(c.env, text),
        readPaper: (paperRef, key) => oaService.readPaperForCheck(c.env, { userId: user.id, ref: paperRef, key, deps }),
        judge: modelFor(deps, PROFILES.auditJudge, user.id, c.req.raw.signal),
      },
      { claim, parts },
    );
    return c.json(out);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "audit_combine_failed", error: e instanceof Error ? e.name : "unknown" }));
    return deny(c, 502, "check_failed", "Those citations could not be checked together just now", "Please try again in a moment.");
  }
});

/** What the page needs before it starts. While the audit is off, or not on for this account, the answer is `{ on: false }` (the page then draws nothing: no rail link). */
auditRoutes.get("/status", async (c) => {
  const door = await requireUser(c, { signIn: DOOR.signIn });
  if (door instanceof Response) return door;
  if (!(await auditSwitchedOn(c.env)) || !(await auditOnFor(c.env, door.user.id))) return c.json({ on: false } satisfies AuditStatusReply);
  const status: AuditStatus = {
    on: true,
    cap: AUDIT_CAP,
    daily: AUDIT_DAILY,
    judgeVersion: AUDIT_JUDGE_VERSION,
    gateOpen: (await readGate(c.env, AUDIT_JUDGE_VERSION)).open,
    fullTextAbsentAllowed: (await flag(c.env, "AUDIT_FULL_TEXT_ABSENT")).position === "on",
  };
  return c.json(status);
});

/**
 * Which paper a reference names, and which version of its text is read: so the page can look a verdict up in its own cache before asking any model (design 5.2 step 8). Reads only: no model, no
 * paper is started or counted. Only the reference's own words go to the public sources, as in "Check references".
 */
auditRoutes.post("/paper", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);
  const read = await readJson(c, 8 * 1024);
  if (read.tooLarge) return deny(c, 413, "too_big", "That reference is too long");
  const ref = readReference((read.value as { reference?: unknown } | null)?.reference);
  if (!ref.ok) return deny(c, 400, "invalid_request", ref.why === "empty" ? "Send the reference" : "That reference is too long", "Send one reference entry at a time.");
  try {
    const resolved = await resolveReference(c.env, ref.text);
    const key = resolved ? oaKey(resolved.ref) : null;
    const out: AuditPeek = { doi: resolved?.ref.doi ?? null, textVersion: key ? await oaService.textVersionOf(c.env, key) : null };
    return c.json(out);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "audit_paper_failed", error: e instanceof Error ? e.name : "unknown" }));
    return deny(c, 502, "check_failed", "That reference could not be looked up just now", "Please try again in a moment.");
  }
});

const FLAG_ID = /^[A-Za-z0-9-]{8,64}$/;
const JUDGE_VERSION = /^aj-[0-9a-f]{16}$/;
const EVIDENCE: readonly EvidenceKind[] = ["full_text", "abstract", "unresolved"];

/**
 * "This verdict is wrong". The default report is the verdict and its paper, never the draft; the claim and a note are kept only when the person ticked the box to send them. No account id is kept
 * with it (the weekly review needs the verdict, not the person), so a second report of the same verdict only changes its category.
 */
auditRoutes.post("/flag", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);
  if (c.env.AUDIT_LIMITER && !(await allows(c.env.AUDIT_LIMITER, `u:${door.user.id}`))) {
    c.header("Retry-After", "60");
    return deny(c, 429, "rate_limited", "Too many reports at once", "Please wait a minute and try again.");
  }
  const read = await readJson(c, 8 * 1024);
  if (read.tooLarge) return deny(c, 413, "too_big", "That report is too long");
  const b = (read.value ?? {}) as Record<string, unknown>;
  const doi = cleanDoi(b.doi);
  const idx = b.sentenceIdx;
  const text = b.text as { claim?: unknown; note?: unknown } | undefined;
  const textOk = text === undefined || (typeof text.claim === "string" && text.claim.length <= MAX_CLAIM_CHARS && typeof text.note === "string" && text.note.length <= 1000);
  if (
    typeof b.verdictId !== "string" || !FLAG_ID.test(b.verdictId) || !doi ||
    !Array.isArray(idx) || idx.length > MAX_SENTENCES_PER_PART || !idx.every((i) => Number.isInteger(i) && i >= 0 && i <= 100_000) ||
    !(AUDIT_FLAG_CATEGORIES as readonly string[]).includes(b.category as string) ||
    !(AUDIT_VERDICTS as readonly string[]).includes(b.verdict as string) ||
    !EVIDENCE.includes(b.evidence as EvidenceKind) ||
    typeof b.judgeVersion !== "string" || !JUDGE_VERSION.test(b.judgeVersion) ||
    !textOk
  ) {
    return deny(c, 400, "invalid_request", "That report does not look right", "Please try again.");
  }
  await c.env.DB.prepare(
    "INSERT INTO audit_flags (verdict_id, doi, sentence_idx, category, verdict, evidence, judge_version, claim, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT (verdict_id) DO UPDATE SET category = excluded.category, claim = excluded.claim, note = excluded.note",
  )
    .bind(b.verdictId, doi, JSON.stringify(idx), b.category as AuditFlagCategory, b.verdict as string, b.evidence as string, b.judgeVersion, text ? (text.claim as string) : null, text ? (text.note as string) : null)
    .run();
  return c.json({ ok: true });
});

/* ---------------------------------------------------------------- shared reports (design 5.5) */

const SHARE_ID = /^[a-f0-9]{24}$/;

/** "Share": the report is cut to what each paper's licence allows and kept in R2 for 30 days. The token is returned once and only its hash is kept. */
auditRoutes.post("/share", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);
  if (c.env.AUDIT_LIMITER && !(await allows(c.env.AUDIT_LIMITER, `u:${door.user.id}`))) {
    c.header("Retry-After", "60");
    return deny(c, 429, "rate_limited", "Too many requests at once", "Please wait a minute and try again.");
  }
  const read = await readJson(c, 128 * 1024);
  if (read.tooLarge) return deny(c, 413, "too_big", "That report is too long to share");
  const req = readShareRequest(read.value);
  if (!req) return deny(c, 400, "invalid_request", "That report does not look right", "Run the audit again, then share it.");
  const made = await createShare(c.env, door.user.id, req);
  if (!made.ok) return deny(c, 429, "share_limit", `You have ${SHARE_MAX_ACTIVE} reports shared already`, "End one of the links first.");
  return c.json({ id: made.id, token: made.token, expiresAt: made.expiresAt }, 201);
});

auditRoutes.get("/shares", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);
  return c.json({ shares: await listShares(c.env.DB, door.user.id) });
});

auditRoutes.delete("/share/:id", async (c) => {
  const door = await requireUser(c, DOOR);
  if (door instanceof Response) return door;
  if (!(await auditOnFor(c.env, door.user.id))) return notFound(c);
  const id = c.req.param("id");
  if (!SHARE_ID.test(id) || !(await deleteShare(c.env, door.user.id, id))) return notFound(c);
  return c.body(null, 204);
});

/**
 * What anyone with the link may read: no sign-in, the token is the credential. A wrong or removed link is one plain 404; an expired one is 410. Not indexed, not cached, and the address (the link is the
 * key) is never sent on as a referrer.
 */
auditRoutes.get("/shared/:token", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  const got = await readShare(c.env, c.req.param("token"));
  if (got.state === "missing") return deny(c, 404, "not_found", "This link does not work", "It was ended, or it never existed.");
  if (got.state === "expired") return deny(c, 410, "expired", "This link has expired", "Reports are kept for 30 days.");
  return c.json({ report: got.report, expiresAt: got.expiresAt });
});
