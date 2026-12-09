import { Hono } from "hono";
import { requireUser, type Door } from "../auth/service";
import { readJson } from "../platform/http/body";
import { depsOf } from "../platform/deps";
import type { HonoEnv } from "../platform/env";
import { PROFILES, modelFor } from "../platform/llm/profiles";
import { deny } from "../problem";
import { ClaimSpanError, MAX_MARKERS, MAX_PARAGRAPH_CHARS, extractClaimSpans, type Span } from "./claims";
import { auditOnFor, auditSwitchedOn } from "./flag";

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
