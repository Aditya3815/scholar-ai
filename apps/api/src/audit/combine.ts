import { z } from "zod";
import type { AuditVerdict, OaRef } from "@scholar/shared";
import { oaKey } from "@scholar/shared";
import type { StreamComplete } from "../platform/llm/port";
import type { PaperForCheck } from "../oa/service";
import { chargeSpend, estimateMicroUsd, underCeiling } from "./allowance";
import { AUDIT_JUDGE_CONFIG, type AuditJudgeConfig } from "./judge";

/**
 * "Do these papers together support the whole claim?" (design 5.2 step 7; plan Task 3.5), for a claim that cites several papers. The browser sends each part's reference, the sentence ids the
 * single check chose, and the verdict it got; the server fetches those public sentences again from the papers (it keeps nothing) and asks once.
 *
 *   some_unchecked    a part could not be checked, or its sentences cannot be found, or the model failed or was unsure. NEVER "together support".
 *   together_not_full the parts do not cover the whole claim (or one of them speaks against it, or found nothing)
 *   together_support  every part holds a sentence, and the reading says the whole claim is covered, confidently
 *
 * It does not take the person's allowance (the parts were each counted when they were checked), but it is a model call, so it stops at the day's ceiling and is charged to it.
 */

export type CombinePart = { reference: string; sentenceIdx: number[]; verdict: AuditVerdict };
export type CombineLine = "together_support" | "together_not_full" | "some_unchecked";
export const MIN_PARTS = 2;
export const MAX_PARTS = 6;
export const MAX_SENTENCES_PER_PART = 6;

export type CombineDeps = {
  db: D1Database;
  day: string;
  ceilingUsd: number;
  resolveReference: (reference: string) => Promise<{ ref: OaRef; retracted: boolean } | null>;
  readPaper: (ref: OaRef, key: string) => Promise<PaperForCheck>;
  judge: StreamComplete;
  cfg?: AuditJudgeConfig;
};

const reply = z.object({ together: z.enum(["full", "partial", "none"]), confidence: z.number().min(0).max(1) });
const defang = (s: string) => s.replace(/<\/?\s*(source|passage|claim)/gi, "[$1");

export async function combineCitations(d: CombineDeps, input: { claim: string; parts: readonly CombinePart[] }): Promise<{ line: CombineLine }> {
  const cfg = d.cfg ?? AUDIT_JUDGE_CONFIG;
  const parts = input.parts;
  // One part that could not be checked is enough: no model is asked.
  if (parts.some((p) => p.verdict === "cannot_check")) return { line: "some_unchecked" };
  // A part that found nothing, or speaks against the claim, means the papers do not together support it: no model is asked either.
  if (parts.some((p) => p.verdict === "nahi_mila" || p.verdict === "ulta")) return { line: "together_not_full" };
  if (parts.some((p) => p.sentenceIdx.length === 0)) return { line: "some_unchecked" };

  if (!(await underCeiling(d.db, d.day, d.ceilingUsd))) return { line: "some_unchecked" };

  // the public sentences again, from each paper
  const sources: string[] = [];
  for (const [i, part] of parts.entries()) {
    const resolved = await d.resolveReference(part.reference);
    const key = resolved ? oaKey(resolved.ref) : null;
    if (!resolved || !key) return { line: "some_unchecked" };
    const paper = await d.readPaper(resolved.ref, key);
    if (paper.state === "pending" || paper.state === "none") return { line: "some_unchecked" };
    const byIdx = new Map((paper.state === "ready" ? paper.chunks : [{ idx: 1000, text: paper.abstract }]).map((c) => [c.idx, c.text]));
    const texts: string[] = [];
    for (const idx of new Set(part.sentenceIdx)) {
      const t = byIdx.get(idx);
      if (t === undefined) return { line: "some_unchecked" };
      texts.push(`<passage idx="${idx}">${defang(t)}</passage>`);
    }
    sources.push(`<source n="${i + 1}">\n${texts.join("\n")}\n</source>`);
  }

  const req = { system: cfg.combineSystem, user: `<claim>${defang(input.claim)}</claim>\n${sources.join("\n")}`, schema: cfg.combineSchema as Record<string, unknown>, maxTokens: 200, label: "audit_combine" };
  let raw: unknown;
  try {
    raw = (await d.judge(req, {})).json;
  } catch {
    return { line: "some_unchecked" };
  } finally {
    await chargeSpend(d.db, d.day, estimateMicroUsd(Math.ceil((req.system.length + req.user.length) / 3) + req.maxTokens)).catch(() => {});
  }
  const r = reply.safeParse(raw);
  if (!r.success || r.data.confidence < cfg.minConfidence) return { line: "some_unchecked" };
  return { line: r.data.together === "full" ? "together_support" : "together_not_full" };
}
