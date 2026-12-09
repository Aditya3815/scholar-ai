import { describe, expect, it } from "vitest";
import type { StoredChunk } from "../docs/qa";
import { AUDIT_TOP_K, retrieveForClaim } from "./retrieve";

const FILLER = "The participants completed the questionnaire in a quiet room after giving consent and were thanked at the end of the session. ";

function chunk(idx: number, text: string, embedding: Float32Array | null = null, page = Math.floor(idx / 1000) + 1): StoredChunk {
  return { idx, page, text, embedding };
}
const cv = (...v: number[]): number[] => v;
function vec(...v: number[]): Float32Array {
  return Float32Array.from(v);
}
/** n filler passages, each on its own, with an embedding pointing away from the claim. */
function filler(n: number, withVec = true): StoredChunk[] {
  return Array.from({ length: n }, (_, i) => chunk(i, `${FILLER}Passage number ${i}.`, withVec ? vec(0, 1, 0) : null, 1));
}

describe("retrieveForClaim", () => {
  it("scores every chunk", () => {
    const out = retrieveForClaim("training reduced error", cv(1, 0, 0), filler(1600));
    expect(out.scored).toBe(1600);
  });

  it("finds a passage by an exact number even when the vector is null", () => {
    const chunks = filler(300, false);
    chunks[217] = chunk(217, "In the second experiment the dropout layer reduced the error by 38% compared with the baseline.", null, 1);
    const out = retrieveForClaim("Dropout reduced by 38%", null, chunks);
    expect(out.passages.map((p) => p.idx)).toContain(217);
  });

  it("weights a number above an ordinary word", () => {
    const chunks = [
      chunk(1, "The baseline error was reduced by half in the second experiment, a large reduction.", null),
      chunk(2, "Results were 38 in the table.", null),
      ...filler(40, false).map((c) => ({ ...c, idx: c.idx + 10 })),
    ];
    const out = retrieveForClaim("error reduced by 38", null, chunks, { k: 1 });
    expect(out.passages[0]?.idx).toBe(2);
  });

  it("returns the union of semantic and lexical top-k without duplicates", () => {
    const chunks = filler(60);
    chunks[5] = chunk(5, "Totally unrelated words about sampling.", vec(1, 0, 0));
    chunks[9] = chunk(9, "The dropout layer reduced the error by 38%.", vec(0, 1, 0));
    const out = retrieveForClaim("dropout reduced the error by 38%", cv(1, 0, 0), chunks);
    const idxs = out.passages.map((p) => p.idx);
    expect(out.n).toBe(idxs.length);
    expect(out.n).toBe(new Set(idxs).size);
    expect(idxs).toContain(5); // the semantic hit
    expect(idxs).toContain(9); // the lexical hit
    expect(out.n).toBeLessThanOrEqual(2 * AUDIT_TOP_K);
  });

  it("is at most 2k passages and at most k when both rankings agree", () => {
    const chunks = Array.from({ length: 50 }, (_, i) => chunk(i, `dropout error ${i} reduced`, vec(1, 0, 0), 1));
    const out = retrieveForClaim("dropout error reduced", cv(1, 0, 0), chunks);
    expect(out.n).toBeLessThanOrEqual(2 * AUDIT_TOP_K);
    expect(out.n).toBeGreaterThanOrEqual(AUDIT_TOP_K);
  });

  it("returns passages in reading order, with page and section", () => {
    const chunks = [
      { ...chunk(2003, "late dropout error reduced", null, 3), section: "Results" },
      { ...chunk(1001, "early dropout error reduced", null, 1), section: "Methods" },
    ];
    const out = retrieveForClaim("dropout error reduced", null, chunks);
    expect(out.passages.map((p) => p.idx)).toEqual([1001, 2003]);
    expect(out.passages[0]).toMatchObject({ page: 1, section: "Methods" });
    expect(out.passages[1]).toMatchObject({ page: 3, section: "Results" });
  });

  it("gives a null section for a chunk that has none", () => {
    const out = retrieveForClaim("dropout", null, [chunk(1, "dropout layer", null)]);
    expect(out.passages[0]?.section).toBeNull();
  });

  it("marks extraction incomplete when text is short for the page count", () => {
    const chunks = [chunk(1, "x".repeat(1500), null, 1)];
    expect(retrieveForClaim("x", null, chunks, { pages: 12 }).extractionComplete).toBe(false);
    expect(retrieveForClaim("x", null, [chunk(1, "x".repeat(4800), null, 1)], { pages: 12 }).extractionComplete).toBe(true);
    expect(retrieveForClaim("x", null, [chunk(1, "x".repeat(4799), null, 1)], { pages: 12 }).extractionComplete).toBe(false);
  });

  it("does not judge extraction when the page count is unknown (XML has no pages)", () => {
    expect(retrieveForClaim("x", null, [chunk(1, "short", null)], { pages: null }).extractionComplete).toBe(true);
    expect(retrieveForClaim("x", null, [chunk(1, "short", null)]).extractionComplete).toBe(true);
  });

  it("says extraction is incomplete when there is no text at all", () => {
    expect(retrieveForClaim("x", null, [], { pages: 5 }).extractionComplete).toBe(false);
    expect(retrieveForClaim("x", null, []).extractionComplete).toBe(false);
  });

  it("reports semanticUsed false when the claim vector is null", () => {
    expect(retrieveForClaim("dropout", null, filler(20)).semanticUsed).toBe(false);
  });

  it("reports semanticUsed false when chunks have no embeddings", () => {
    expect(retrieveForClaim("dropout", cv(1, 0, 0), filler(20, false)).semanticUsed).toBe(false);
  });

  it("reports semanticUsed false when the embedding is from another model (length differs)", () => {
    const chunks = filler(20).map((c) => ({ ...c, embedding: vec(1, 0) }));
    expect(retrieveForClaim("dropout", cv(1, 0, 0), chunks).semanticUsed).toBe(false);
  });

  it("reports semanticUsed true when both sides have comparable vectors", () => {
    expect(retrieveForClaim("dropout", cv(1, 0, 0), filler(20)).semanticUsed).toBe(true);
  });

  it("does not hold back a reference-list passage the way chat does: every passage competes equally", () => {
    const chunks = [{ ...chunk(1, "Smith, J. (2019). Dropout reduces error by 38%. Journal.", null), kind: "references" as const }, ...filler(30, false).map((c) => ({ ...c, idx: c.idx + 10 }))];
    expect(retrieveForClaim("dropout reduces error by 38%", null, chunks).passages.map((p) => p.idx)).toContain(1);
  });

  it("copes with an empty claim and an empty paper", () => {
    expect(retrieveForClaim("", null, filler(5)).passages.length).toBeLessThanOrEqual(2 * AUDIT_TOP_K);
    const none = retrieveForClaim("dropout", null, []);
    expect(none).toMatchObject({ passages: [], scored: 0, n: 0 });
  });

  it("breaks ties by reading order, so the same input gives the same passages", () => {
    const chunks = Array.from({ length: 40 }, (_, i) => chunk(i, "identical text about dropout", null, 1));
    const a = retrieveForClaim("dropout", null, chunks).passages.map((p) => p.idx);
    const b = retrieveForClaim("dropout", null, [...chunks].reverse()).passages.map((p) => p.idx);
    expect(a).toEqual(b);
  });
});
