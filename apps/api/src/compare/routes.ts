import { Hono } from "hono";
import { MAX_OA_ABSTRACT_CHARS } from "@scholar/shared";
import { requireUser } from "../auth/service";
import { readJson } from "../platform/http/body";
import { depsOf } from "../platform/deps";
import { PROFILES, modelFor } from "../platform/llm/profiles";
import { deny } from "../problem";
import type { HonoEnv } from "../platform/env";
import { ASPECTS, MAX_PAPERS, MIN_PAPERS, compareAbstracts, type ComparePaper } from "./compare";
import { MAX_GAP_PAPERS, MIN_GAP_PAPERS, findGaps } from "./gaps";

/** The papers of a request: title, year and the abstract the card shows, cleaned and cut. */
export function readPapers(body: unknown, min: number, max: number): { ok: true; papers: ComparePaper[] } | { ok: false; detail: string } {
  const list = Array.isArray((body as { papers?: unknown } | null)?.papers) ? ((body as { papers: unknown[] }).papers) : [];
  if (list.length < min || list.length > max) return { ok: false, detail: `Pick ${min} to ${max} papers` };
  const papers: ComparePaper[] = list.map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const year = typeof o.year === "number" && Number.isInteger(o.year) && o.year > 0 && o.year < 3000 ? o.year : null;
    return {
      n: i + 1,
      title: (typeof o.title === "string" ? o.title.replace(/\s+/g, " ").trim() : "").slice(0, 300),
      year,
      abstract: (typeof o.abstract === "string" ? o.abstract.replace(/\s+/g, " ").trim() : "").slice(0, MAX_OA_ABSTRACT_CHARS),
    };
  });
  if (papers.some((p) => p.title.length === 0)) return { ok: false, detail: "Every paper needs a title" };
  return { ok: true, papers };
}

export const compareRoutes = new Hono<HonoEnv>();

/**
 * POST /api/v1/papers/compare: two to four papers (title, year and the abstract the card already shows), compared side by side. Every cell is a sentence of the paper's own abstract.
 * Nothing about the papers or the person is stored; the AI log keeps counts only.
 */
compareRoutes.post("/", async (c) => {
  const got = await requireUser(c, { signIn: "Sign in to compare papers" });
  if (got instanceof Response) return got;
  const read = readPapers(await readJson(c), MIN_PAPERS, MAX_PAPERS);
  if (!read.ok) return deny(c, 400, "invalid_papers", read.detail.startsWith("Every") ? read.detail : "Pick 2 to 4 papers to compare");
  const papers = read.papers;
  const deps = depsOf(c);
  if (!deps.models) return deny(c, 503, "ai_unavailable", "Comparing is unavailable right now");
  const result = await compareAbstracts({ papers, complete: modelFor(deps, PROFILES.docsAsk, got.user.id), label: "compare_papers" });
  if (result.reason === "quota") return deny(c, 429, "quota", "You have used today's AI allowance");
  return c.json({ aspects: ASPECTS, papers: papers.map((p, i) => ({ n: p.n, title: p.title, year: p.year, read: result.rows[i]!.read, cells: result.rows[i]!.cells })), reason: result.reason });
});

/**
 * POST /api/v1/papers/gaps: two to ten papers (as for compare). The sentences where the abstracts themselves name what is open, and up to five suggestions tied to those sentences. Nothing
 * is stored.
 */
export const gapRoutes = new Hono<HonoEnv>();
gapRoutes.post("/", async (c) => {
  const got = await requireUser(c, { signIn: "Sign in to look for gaps" });
  if (got instanceof Response) return got;
  const read = readPapers(await readJson(c), MIN_GAP_PAPERS, MAX_GAP_PAPERS);
  if (!read.ok) return deny(c, 400, "invalid_papers", read.detail.startsWith("Every") ? read.detail : "Pick 2 to 10 papers to look for gaps");
  const deps = depsOf(c);
  if (!deps.models) return deny(c, 503, "ai_unavailable", "Looking for gaps is unavailable right now");
  const result = await findGaps({ papers: read.papers, complete: modelFor(deps, PROFILES.docsAsk, got.user.id), label: "gap_analysis" });
  if (result.reason === "quota") return deny(c, 429, "quota", "You have used today's AI allowance");
  return c.json({ papers: read.papers.map((p) => ({ n: p.n, title: p.title, year: p.year, read: p.abstract.length >= 40 })), gaps: result.gaps, hypotheses: result.hypotheses, reason: result.reason });
});
