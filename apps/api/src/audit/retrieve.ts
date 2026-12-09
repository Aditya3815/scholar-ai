import { words } from "@scholar/shared";
import type { StoredChunk } from "../docs/qa";

/**
 * Which passages of a paper the audit judge is shown for one claim (design 4.2). Unlike chat, every passage is scored (no pre-filter, no reference-list discount) and the
 * judge gets the union of two rankings: the top K by meaning and the top K by words, with numbers weighted up. A claim that hangs on a figure ("reduced by 38%") is found by
 * that figure even when the embedding misses it, or when there is no embedding at all.
 */
export type Passage = { idx: number; page: number; text: string; section: string | null };
export type RetrievalOut = {
  /** In reading order. At most 2 * AUDIT_TOP_K, fewer when the two rankings share passages. */
  passages: Passage[];
  /** How many chunks were scored: all of them. The gate job checks this equals the paper's chunk count. */
  scored: number;
  n: number;
  /** False when the text is short for the page count (a scan, a bad extraction): the judge must not read "not found" from it. */
  extractionComplete: boolean;
  /** False when the semantic ranking did not run (no claim vector, or no chunk with a vector of the same length), so only the lexical ranking chose the passages. */
  semanticUsed: boolean;
};

export const AUDIT_TOP_K = 8;
/** A number in the claim counts this many times an ordinary word. */
export const NUMBER_WEIGHT = 3;
/** Fewer characters than this per page means the extraction lost text. A choice of this code, not measured; the pilot reports how often it fires. */
export const MIN_CHARS_PER_PAGE = 400;

// The layering rule keeps audit/ from importing docs/ past its service.ts, so the two small helpers of docs/vector.ts that retrieval needs are written here: the same stop words, so a claim is
// reduced to the same content words as a chat question, and plain cosine.
const STOP = new Set(
  "a an the of in on at to for from by with and or but not is are was were be been being this that these those it its as into than then so such which who whom what when where why how do does did can could should would may might will shall we our us you your they their there here about over under between across per via also using used use paper study".split(" "),
);
const keywords = (s: string): string[] => [...new Set(words(s).filter((w) => w.length > 2 && !STOP.has(w)))];

function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const K1 = 1.2;
const B = 0.75;

const hasDigit = (w: string) => /\d/.test(w);

/** The claim's terms: its content words, and every token with a digit however short ("38", "p05"), once each. */
function claimTerms(claim: string): string[] {
  const kw = new Set(keywords(claim));
  return [...new Set(words(claim).filter((w) => hasDigit(w) || kw.has(w)))];
}

/** A byte-for-byte same order for the same input, whatever order the chunks came in: ties go to the earlier passage. */
const byScoreThenIdx = (a: { score: number; c: StoredChunk }, b: { score: number; c: StoredChunk }) => b.score - a.score || a.c.idx - b.c.idx;

export function retrieveForClaim(claim: string, claimVec: number[] | null, chunks: readonly StoredChunk[], opts: { k?: number; pages?: number | null } = {}): RetrievalOut {
  const k = opts.k ?? AUDIT_TOP_K;
  const terms = claimTerms(claim);

  // Lexical: BM25-lite over every chunk. Term frequencies are counted once per chunk and reused for the document frequencies.
  const tfs = chunks.map((c) => {
    const m = new Map<string, number>();
    const ws = words(c.text);
    for (const w of ws) m.set(w, (m.get(w) ?? 0) + 1);
    return { m, len: ws.length };
  });
  const N = chunks.length;
  const avg = N ? tfs.reduce((s, t) => s + t.len, 0) / N || 1 : 1;
  const idf = new Map<string, number>();
  for (const t of terms) {
    let df = 0;
    for (const f of tfs) if (f.m.has(t)) df++;
    idf.set(t, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  }
  const lex = chunks.map((c, i) => {
    const f = tfs[i]!;
    let score = 0;
    for (const t of terms) {
      const tf = f.m.get(t) ?? 0;
      if (!tf) continue;
      score += (hasDigit(t) ? NUMBER_WEIGHT : 1) * (idf.get(t) ?? 0) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * f.len) / avg)));
    }
    return { c, score };
  });

  // Semantic: cosine, for chunks whose vector has the claim vector's length (another model's vectors are not comparable and are not guessed at).
  const comparable = claimVec ? chunks.filter((c) => c.embedding && c.embedding.length === claimVec.length) : [];
  const semanticUsed = comparable.length > 0;
  const sem = semanticUsed ? comparable.map((c) => ({ c, score: cosine(claimVec as number[], c.embedding as Float32Array) })) : [];

  const pick = new Map<number, StoredChunk>();
  for (const r of sem.sort(byScoreThenIdx).slice(0, k)) pick.set(r.c.idx, r.c);
  // A passage that shares no term with the claim is not a lexical hit, so a claim with no usable words adds nothing here.
  for (const r of lex.filter((x) => x.score > 0).sort(byScoreThenIdx).slice(0, k)) pick.set(r.c.idx, r.c);

  const passages = [...pick.values()]
    .sort((a, b) => a.idx - b.idx)
    .map((c) => ({ idx: c.idx, page: c.page, text: c.text, section: c.section ?? null }));

  const chars = chunks.reduce((s, c) => s + c.text.length, 0);
  const extractionComplete = chunks.length > 0 && (opts.pages == null || chars >= MIN_CHARS_PER_PAGE * opts.pages);

  return { passages, scored: chunks.length, n: passages.length, extractionComplete, semanticUsed };
}
