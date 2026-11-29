import { splitSentences } from "@scholar/shared";
import type { Complete } from "../platform/llm/port";
import { QuotaError } from "../platform/llm";
import { abstractOf, shownSentence, type ComparePaper } from "./compare";

/**
 * Gaps in a set of papers (Diagram 4 of the architecture plan), read from their ABSTRACTS only: about two to ten papers the person chose. The model answers in numbers wherever it can:
 *   gaps        per paper, the sentences where the abstract itself says something is limited, unknown or left for later (shown word for word);
 *   hypotheses  at most five suggestions of what to look at next, each tied to the sentences it rests on, and to any sentence that points the other way (the check for a counterexample
 *               is part of the same reading). A suggestion has no support unless a real sentence is named, and one without support is not shown.
 * A hypothesis is the model's own wording, so it is shown after the sentences it rests on, labelled a suggestion, and never says that nobody has done something: a claim of that kind is
 * dropped (only "not found in these abstracts" can be said, and the page says it).
 */

export const MIN_GAP_PAPERS = 2;
export const MAX_GAP_PAPERS = 10;
export const MAX_HYPOTHESES = 5;
const MAX_GAP_SENTENCES = 3;
const MAX_HYPOTHESIS_CHARS = 240;
const MAX_REFS = 3;

/** Wording that claims an absence in the world (not in these abstracts): never shown. */
export const ABSENCE_CLAIM = /\b(no one|nobody|none has|never (?:been|done|studied|tested|explored|examined)|first (?:to|study|paper|work)|novel|unexplored|has not (?:been )?(?:been )?(?:studied|done|explored|tested)|no (?:study|studies|research|work|paper)s?\b)/i;

export type Ref = { n: number; sentence: string };
export type Hypothesis = { text: string; support: Ref[]; against: Ref[] };
export type GapResult = {
  gaps: { n: number; sentences: string[] }[];
  hypotheses: Hypothesis[];
  reason: "no_abstract" | "failed" | "unusable" | "quota" | null;
  model: string | null;
};

export const GAPS_SYSTEM = [
  "You help a researcher see what a set of papers leaves open. Each paper is given as its abstract, split into numbered sentences (S1, S2, ...). Use only these abstracts, never outside knowledge.",
  "gaps: for each paper, the numbers of the sentences (at most three) where the abstract itself says something is limited, unknown, unresolved or left for future work. An empty list when it says none.",
  `hypotheses: at most ${MAX_HYPOTHESES} short suggestions (one sentence each) of what to examine next, each resting on those sentences. For each, give support: the paper and sentence numbers it rests on, and against: the paper and sentence numbers, if any, that point the other way.`,
  "Never write that nobody has done something, that something is new or unexplored: you only see these abstracts. Write a suggestion as 'It may be worth checking whether ...'. Answer as JSON.",
].join(" ");

const NUMS = { type: "array", items: { type: "integer" }, maxItems: MAX_GAP_SENTENCES } as const;
const REFS = { type: "array", maxItems: MAX_REFS, items: { type: "object", properties: { n: { type: "integer" }, s: { type: "integer" } }, required: ["n", "s"] } } as const;
export const GAPS_SCHEMA = {
  type: "object",
  properties: {
    gaps: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, sentences: NUMS }, required: ["n", "sentences"] } },
    hypotheses: { type: "array", maxItems: MAX_HYPOTHESES, items: { type: "object", properties: { text: { type: "string" }, support: REFS, against: REFS }, required: ["text", "support", "against"] } },
  },
  required: ["gaps", "hypotheses"],
} as const;

export function buildGapsPrompt(papers: readonly ComparePaper[]): string {
  return papers.map((p) => `[${p.n}] ${p.title}${p.year ? ` (${p.year})` : ""}\n${splitSentences(abstractOf(p)).map((x, i) => `S${i + 1} ${x}`).join(" ")}`).join("\n\n");
}

const refsOf = (raw: unknown, byN: ReadonlyMap<number, ComparePaper>): Ref[] => {
  if (!Array.isArray(raw)) return [];
  const out: Ref[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const paper = typeof o.n === "number" ? byN.get(o.n) : undefined;
    if (!paper) continue;
    const sentence = shownSentence(paper, o.s);
    const key = `${paper.n}:${sentence}`;
    if (!sentence || seen.has(key) || out.length >= MAX_REFS) continue;
    seen.add(key);
    out.push({ n: paper.n, sentence });
  }
  return out;
};

/** What the model said, as far as the abstracts bear it out. */
export function readGaps(raw: unknown, papers: readonly ComparePaper[]): { gaps: GapResult["gaps"]; hypotheses: Hypothesis[] } | null {
  const o = raw as { gaps?: unknown; hypotheses?: unknown } | null;
  if (!o || !Array.isArray(o.gaps) || !Array.isArray(o.hypotheses)) return null;
  const byN = new Map(papers.map((p) => [p.n, p]));
  const gaps: GapResult["gaps"] = [];
  const done = new Set<number>();
  for (const g of o.gaps) {
    const x = (g ?? {}) as Record<string, unknown>;
    const paper = typeof x.n === "number" ? byN.get(x.n) : undefined;
    if (!paper || done.has(paper.n)) continue;
    done.add(paper.n);
    const seen = new Set<string>();
    const sentences: string[] = [];
    for (const s of Array.isArray(x.sentences) ? x.sentences : []) {
      const t = shownSentence(paper, s);
      if (t && !seen.has(t) && sentences.length < MAX_GAP_SENTENCES) { seen.add(t); sentences.push(t); }
    }
    if (sentences.length > 0) gaps.push({ n: paper.n, sentences });
  }
  const hypotheses: Hypothesis[] = [];
  for (const h of o.hypotheses) {
    if (hypotheses.length >= MAX_HYPOTHESES) break;
    const x = (h ?? {}) as Record<string, unknown>;
    const text = typeof x.text === "string" ? x.text.replace(/\s+/g, " ").trim() : "";
    if (text.length < 10 || text.length > MAX_HYPOTHESIS_CHARS || ABSENCE_CLAIM.test(text)) continue;
    const support = refsOf(x.support, byN);
    if (support.length === 0) continue;
    hypotheses.push({ text, support, against: refsOf(x.against, byN) });
  }
  return { gaps, hypotheses };
}

/** Never throws: a failed or unusable call gives an empty result with the reason. */
export async function findGaps(args: { papers: readonly ComparePaper[]; complete: Complete; label?: string }): Promise<GapResult> {
  const usable = args.papers.filter((p) => p.abstract.trim().length >= 40);
  const none = (reason: GapResult["reason"], model: string | null = null): GapResult => ({ gaps: [], hypotheses: [], reason, model });
  if (usable.length < MIN_GAP_PAPERS) return none("no_abstract");
  let r: { json: unknown; model: string };
  try {
    r = await args.complete({ system: GAPS_SYSTEM, user: buildGapsPrompt(usable), schema: GAPS_SCHEMA as unknown as Record<string, unknown>, maxTokens: 3000, label: args.label ?? "gap_analysis" });
  } catch (e) {
    return none(e instanceof QuotaError || (e instanceof Error && e.name === "QuotaError") ? "quota" : "failed");
  }
  const read = readGaps(r.json, usable);
  if (!read) return none("unusable", r.model);
  return { ...read, reason: null, model: r.model };
}
