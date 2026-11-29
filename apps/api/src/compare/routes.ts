import { Hono } from "hono";
import { MAX_OA_ABSTRACT_CHARS } from "@scholar/shared";
import { requireUser } from "../auth/service";
import { readJson } from "../platform/http/body";
import { depsOf } from "../platform/deps";
import { PROFILES, modelFor } from "../platform/llm/profiles";
import { deny } from "../problem";
import type { HonoEnv } from "../platform/env";
import { ASPECTS, MAX_PAPERS, MIN_PAPERS, compareAbstracts, type ComparePaper } from "./compare";

export const compareRoutes = new Hono<HonoEnv>();

/**
 * POST /api/v1/papers/compare: two to four papers (title, year and the abstract the card already shows), compared side by side. Every cell is a sentence of the paper's own abstract.
 * Nothing about the papers or the person is stored; the AI log keeps counts only.
 */
compareRoutes.post("/", async (c) => {
  const got = await requireUser(c, { signIn: "Sign in to compare papers" });
  if (got instanceof Response) return got;
  const body = (await readJson(c)) as { papers?: unknown } | null;
  const list = Array.isArray(body?.papers) ? (body!.papers as unknown[]) : [];
  if (list.length < MIN_PAPERS || list.length > MAX_PAPERS) return deny(c, 400, "invalid_papers", `Pick ${MIN_PAPERS} to ${MAX_PAPERS} papers to compare`);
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
  if (papers.some((p) => p.title.length === 0)) return deny(c, 400, "invalid_papers", "Every paper needs a title");
  const deps = depsOf(c);
  if (!deps.models) return deny(c, 503, "ai_unavailable", "Comparing is unavailable right now");
  const result = await compareAbstracts({ papers, complete: modelFor(deps, PROFILES.docsAsk, got.user.id), label: "compare_papers" });
  if (result.reason === "quota") return deny(c, 429, "quota", "You have used today's AI allowance");
  return c.json({ aspects: ASPECTS, papers: papers.map((p, i) => ({ n: p.n, title: p.title, year: p.year, read: result.rows[i]!.read, cells: result.rows[i]!.cells })), reason: result.reason });
});
