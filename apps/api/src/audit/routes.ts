import { Hono } from "hono";
import { requireUser, type Door } from "../auth/service";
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
import { dailyCeilingUsd } from "./allowance";
import { readGate } from "./gate";

/**
 * The Citation Audit's stateless routes (design 5.2): the browser orchestrates, the server answers each request and keeps nothing of it. A request's text (the paragraph, a claim) is never logged
 * and never stored here: no route of this file writes a log line with it, and the error paths answer with fixed words.
 */
export const auditRoutes = new Hono<HonoEnv>();

const DOOR: Door = { signIn: "Sign in to check citations", ack: { title: "Please read how your text is handled first", detail: "A short note appears before you check a draft." } };
/** The body of the claims request: a paragraph and its markers' places is a few KB; this is the room for the largest paragraph and a full marker list. */
const MAX_BODY_BYTES = 64 * 1024;

const notFound = (c: Parameters<typeof deny>[0]) => deny(c, 404, "not_found", "Not found");

// While the audit is off none of it exists, for anybody, signed in or not.
auditRoutes.use("*", async (c, next) => {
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
        resolveReference: async (text) => {
          // a reference names a paper only when it was verified to be that paper: a near miss ("mismatch") is a different paper
          const { result } = await verifyReferenceService(c.env, text);
          const doi = result.status === "verified" ? result.match?.doi : null;
          return doi ? { ref: { doi }, retracted: result.retracted === true } : null;
        },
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
