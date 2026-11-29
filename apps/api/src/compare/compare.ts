import { abstractRead, sentenceAt, splitSentences } from "@scholar/shared";
import type { Complete } from "../platform/llm/port";
import { QuotaError } from "../platform/llm";

/**
 * Compare two to four papers side by side, from their abstracts. The model is shown each abstract as numbered sentences and answers in numbers only: for each paper and each aspect, which
 * sentences say it (none when the abstract does not). The server turns those numbers into the sentences of the abstract, so every cell of the table is text of the paper, never words of the
 * model. An aspect the abstract does not state stays empty and is shown as "not stated in the abstract" (never as "the paper does not do this"). Nothing is stored.
 */

export const ASPECTS = ["aim", "method", "data", "finding", "limits"] as const;
export type Aspect = (typeof ASPECTS)[number];

export const MIN_PAPERS = 2;
export const MAX_PAPERS = 4;
const MAX_CELL_SENTENCES = 2;
/** Some aspects are one sentence: a second one is almost always another aspect (a "question" cell that also holds the method). */
const CELL_LIMIT: Record<string, number> = { aim: 1, finding: 2, method: 2, data: 2, limits: 2 };

export type ComparePaper = { n: number; title: string; year: number | null; abstract: string };
export type CompareRow = { n: number; read: boolean; cells: Record<Aspect, string[]> };
export type Comparison = { rows: CompareRow[]; reason: "no_abstract" | "failed" | "unusable" | "quota" | null; model: string | null };

const empty = (): Record<Aspect, string[]> => ({ aim: [], method: [], data: [], finding: [], limits: [] });

/** The abstract as far as the model reads it, and a sentence of it cut at a word when it is very long (still word for word). */
const MAX_SENTENCE_CHARS = 300;
export const abstractOf = (p: ComparePaper): string => abstractRead(p.abstract);
export const shownSentence = (p: ComparePaper, s: unknown): string => {
  const t = sentenceAt(abstractOf(p), s);
  if (t.length <= MAX_SENTENCE_CHARS) return t;
  const cut = t.lastIndexOf(" ", MAX_SENTENCE_CHARS);
  return t.slice(0, cut > MAX_SENTENCE_CHARS * 0.5 ? cut : MAX_SENTENCE_CHARS);
};

export const COMPARE_SYSTEM = [
  "You help a researcher compare papers. Each paper is given as its abstract, split into numbered sentences (S1, S2, ...).",
  "For every paper and every aspect, name the sentence numbers that state that aspect, at most two (one for aim), or an empty list when the abstract does not state it. Never guess and never use outside knowledge.",
  "Aspects: aim (the question or goal), method (how it was done), data (the sample, dataset or material), finding (the main result), limits (a limitation the abstract itself states).",
  "Answer in numbers only, as JSON.",
].join(" ");

const NUMS = { type: "array", items: { type: "integer" }, maxItems: MAX_CELL_SENTENCES } as const;
export const COMPARE_SCHEMA = {
  type: "object",
  properties: {
    papers: {
      type: "array",
      items: { type: "object", properties: { n: { type: "integer" }, ...Object.fromEntries(ASPECTS.map((a) => [a, NUMS])) }, required: ["n", ...ASPECTS] },
    },
  },
  required: ["papers"],
} as const;

export function buildPrompt(papers: readonly ComparePaper[]): string {
  return papers.map((p) => `[${p.n}] ${p.title}${p.year ? ` (${p.year})` : ""}\n${splitSentences(abstractOf(p)).map((x, i) => `S${i + 1} ${x}`).join(" ")}`).join("\n\n");
}

/** The model's numbers as sentences of the abstracts. Anything that is not a sentence of that paper is dropped. */
export function readCells(raw: unknown, papers: readonly ComparePaper[]): Map<number, Record<Aspect, string[]>> {
  const out = new Map<number, Record<Aspect, string[]>>();
  const list = (raw as { papers?: unknown } | null)?.papers;
  if (!Array.isArray(list)) return out;
  const byN = new Map(papers.map((p) => [p.n, p]));
  for (const item of list) {
    const o = item as Record<string, unknown> | null;
    const paper = typeof o?.n === "number" ? byN.get(o.n) : undefined;
    if (!o || !paper || out.has(o.n as number)) continue;
    const cells = empty();
    for (const a of ASPECTS) {
      const nums = Array.isArray(o[a]) ? (o[a] as unknown[]) : [];
      const seen = new Set<number>();
      for (const s of nums) {
        if (typeof s !== "number" || seen.has(s) || seen.size >= (CELL_LIMIT[a] ?? MAX_CELL_SENTENCES)) continue;
        const text = shownSentence(paper, s);
        if (text) { seen.add(s); cells[a].push(text); }
      }
    }
    out.set(o.n as number, cells);
  }
  return out;
}

/** Never throws: a failed or unusable model call gives empty rows with the reason. */
export async function compareAbstracts(args: { papers: readonly ComparePaper[]; complete: Complete; label?: string }): Promise<Comparison> {
  const usable = args.papers.filter((p) => p.abstract.trim().length >= 40);
  const blank = (reason: Comparison["reason"], model: string | null = null): Comparison => ({ rows: args.papers.map((p) => ({ n: p.n, read: false, cells: empty() })), reason, model });
  if (usable.length < MIN_PAPERS) return blank("no_abstract");
  let r: { json: unknown; model: string };
  try {
    r = await args.complete({ system: COMPARE_SYSTEM, user: buildPrompt(usable), schema: COMPARE_SCHEMA as unknown as Record<string, unknown>, maxTokens: 2500, label: args.label ?? "compare_papers" });
  } catch (e) {
    return blank(e instanceof QuotaError || (e instanceof Error && e.name === "QuotaError") ? "quota" : "failed");
  }
  const cells = readCells(r.json, usable);
  if (cells.size === 0) return blank("unusable", r.model);
  return { rows: args.papers.map((p) => ({ n: p.n, read: cells.has(p.n), cells: cells.get(p.n) ?? empty() })), reason: null, model: r.model };
}
