import type { Paper } from "@scholar/shared";

/**
 * Reordering the best papers of a list by meaning (the SEARCH_SEMANTIC gate, off by default).
 *
 * The word-based rerank (rank.ts) cannot see that "ways of teaching children to read" and "phonics instruction in primary school" are about the same thing, nor judge a query in Hindi or
 * Odia (it leaves such a list as the sources ordered it). Here the query and the best papers (title and the start of the abstract) are embedded together in ONE call, and each paper's
 * cosine to the query moves it a little: 0.7 of the order it already had, 0.3 of the meaning. The same papers come back, nothing is removed, and the papers after the first MAX stay where
 * they were. A failing, slow or odd embedder leaves the list exactly as it was.
 */
const MAX = 24;
const TEXT_CHARS = 500;
const WAIT_MS = 4000;
const KEEP = 0.7;

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

export async function semanticRerank(papers: Paper[], query: string, embed: ((texts: string[]) => Promise<number[][]>) | undefined): Promise<Paper[]> {
  if (!embed || papers.length < 3 || query.trim().length < 2) return papers;
  const head = papers.slice(0, MAX);
  let vecs: number[][];
  try {
    const texts = [query.slice(0, 300), ...head.map((p) => `${p.title}. ${(p.abstract ?? "").slice(0, TEXT_CHARS)}`.trim())];
    vecs = await Promise.race([embed(texts), new Promise<never>((_, no) => setTimeout(() => no(new Error("embedding too slow")), WAIT_MS))]);
  } catch {
    return papers;
  }
  if (vecs.length !== head.length + 1 || vecs.some((v) => !Array.isArray(v) || v.length === 0 || v.length !== vecs[0]!.length)) return papers;

  const sims = head.map((_, i) => cosine(vecs[0]!, vecs[i + 1]!));
  const lo = Math.min(...sims);
  const hi = Math.max(...sims);
  if (!(hi - lo > 1e-6)) return papers; // nothing tells one paper from another
  const top = Math.max(...head.map((p) => p.score), 1e-9);
  const moved = head
    .map((p, i) => ({ p, i, s: KEEP * (p.score / top) + (1 - KEEP) * ((sims[i]! - lo) / (hi - lo)) }))
    .sort((a, b) => b.s - a.s || a.i - b.i);
  // The scores stay between the list's best and the best of the papers left alone, so a list sorted by score is the list as returned.
  const best = head[0]!.score;
  const floor = papers[MAX]?.score ?? 0;
  return [...moved.map(({ p, s }) => ({ ...p, score: floor + (best - floor) * s })), ...papers.slice(MAX)];
}
