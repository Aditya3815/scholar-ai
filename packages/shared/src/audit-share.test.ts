import { describe, expect, it } from "vitest";
import { SOURCE_CAPS, capSnapshot, firstWords, isOpenLicense, wordCount, type SharedReport, type SharedVerdict } from "./audit-share";

const sentence = (n: number, tag = "s") => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";
const verdict = (over: Partial<SharedVerdict> = {}): SharedVerdict => ({
  marker: "[1]", verdict: "support", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, n: 8, license: "CC-BY-4.0", retracted: false, doi: "10.1000/a",
  sentences: [], diff: null, fullTextAbsentAllowed: false, ...over,
});
const report = (...vs: SharedVerdict[]): SharedReport => ({ v: 1, createdAt: "2026-12-09T00:00:00.000Z", judgeVersion: "aj-1", claims: [{ text: "c", combined: null, verdicts: vs }] });
const out = (r: SharedReport) => r.claims[0]!.verdicts;

describe("which licences are open", () => {
  it("CC BY (any version, any spelling) and CC0; nothing else", () => {
    for (const l of ["CC-BY-4.0", "cc-by", "CC BY 3.0", "cc_by_4.0", "CC0-1.0", "cc0", "CC-0"]) expect(isOpenLicense(l), l).toBe(true);
    for (const l of ["CC-BY-NC-4.0", "cc-by-sa", "CC-BY-ND-4.0", "publisher-specific-oa", "all rights reserved", "", null]) expect(isOpenLicense(l), String(l)).toBe(false);
  });
});

describe("capSnapshot: one verdict", () => {
  it("a CC BY verdict with 3 sentences keeps 2", () => {
    const r = out(capSnapshot(report(verdict({ sentences: [sentence(10, "a"), sentence(10, "b"), sentence(10, "c")] }))))[0]!;
    expect(r.sentences).toHaveLength(2);
    expect(r.sentences[0]).toBe(sentence(10, "a"));
  });
  it("any other licence keeps 1 sentence of at most 40 words, and says it was cut", () => {
    const r = out(capSnapshot(report(verdict({ license: "CC-BY-NC-4.0", sentences: [sentence(60, "a"), sentence(5, "b")] }))))[0]!;
    expect(r.sentences).toHaveLength(1);
    expect(wordCount(r.sentences[0]!.replace(/…$/, ""))).toBe(40);
    expect(r.sentences[0]).toMatch(/…$/);
    expect(r.doi).toBe("10.1000/a");
  });
  it("an unknown licence is treated as 'other'", () => {
    const r = out(capSnapshot(report(verdict({ license: null, sentences: [sentence(50), sentence(5)] }))))[0]!;
    expect(r.sentences).toHaveLength(1);
    expect(wordCount(r.sentences[0]!.replace(/…$/, ""))).toBe(40);
  });
  it("a sentence of exactly 40 words is not cut", () => {
    const r = out(capSnapshot(report(verdict({ license: null, sentences: [sentence(40)] }))))[0]!;
    expect(r.sentences[0]).toBe(sentence(40));
  });
  it("without the paper's DOI a non-open verdict keeps no lines from the paper at all", () => {
    const r = out(capSnapshot(report(verdict({ license: null, doi: null, sentences: [sentence(5)], diff: { paper: "a b", draft: "x" } }))))[0]!;
    expect([r.sentences, r.diff]).toEqual([[], null]);
  });
  it("what is not the paper's text is untouched", () => {
    const v = verdict({ verdict: "overstated", sentences: [sentence(3)], diff: { paper: "association", draft: "always beats the other one in every single case I could think of ".repeat(5) } });
    const r = out(capSnapshot(report(v)))[0]!;
    expect(r.diff!.draft).toBe(v.diff!.draft);
    expect([r.marker, r.verdict, r.evidence, r.n, r.license, r.retracted]).toEqual([v.marker, v.verdict, v.evidence, v.n, v.license, v.retracted]);
  });
  it("the paper's phrase in a diff is cut to 40 words", () => {
    const r = out(capSnapshot(report(verdict({ verdict: "overstated", diff: { paper: sentence(80), draft: "d" } }))))[0]!;
    expect(wordCount(r.diff!.paper.replace(/…$/, ""))).toBe(40);
  });
  it("does not change what it was given", () => {
    const input = report(verdict({ sentences: [sentence(10), sentence(10), sentence(10)] }));
    const before = JSON.stringify(input);
    capSnapshot(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("capSnapshot: one paper, the whole report", () => {
  it("350 words from one paper come to at most 300", () => {
    const vs = [1, 2, 3, 4].map(() => verdict({ sentences: [sentence(90, "x"), sentence(90, "y")] }));
    const total = out(capSnapshot(report(...vs))).flatMap((v) => v.sentences).reduce((n, s) => n + wordCount(s.replace(/…$/, "")), 0);
    expect(total).toBeLessThanOrEqual(SOURCE_CAPS.paperWords);
    expect(total).toBe(300);
  });
  it("the words are counted over the paper's verdicts in order: the later ones lose", () => {
    const vs = [verdict({ sentences: [sentence(200)] }), verdict({ sentences: [sentence(200)] }), verdict({ sentences: [sentence(200)] })];
    const r = out(capSnapshot(report(...vs)));
    expect(r.map((v) => v.sentences.length)).toEqual([1, 1, 0]);
    expect(wordCount(r[1]!.sentences[0]!.replace(/…$/, ""))).toBe(100);
  });
  it("another paper has a budget of its own", () => {
    const vs = [verdict({ sentences: [sentence(300)] }), verdict({ doi: "10.1000/b", sentences: [sentence(250)] })];
    const r = out(capSnapshot(report(...vs)));
    expect(wordCount(r[1]!.sentences[0]!)).toBe(250);
  });
  it("counts across claims, not per claim", () => {
    const rep: SharedReport = { v: 1, createdAt: "t", judgeVersion: "aj-1", claims: [1, 2].map(() => ({ text: "c", combined: null, verdicts: [verdict({ sentences: [sentence(200)] })] })) };
    const n = capSnapshot(rep).claims.flatMap((c) => c.verdicts).flatMap((v) => v.sentences).reduce((a, s) => a + wordCount(s.replace(/…$/, "")), 0);
    expect(n).toBe(300);
  });
  it("the paper's phrase in a diff uses the same budget", () => {
    const r = out(capSnapshot(report(verdict({ sentences: [sentence(290)], diff: { paper: sentence(30), draft: "d" } }))))[0]!;
    expect(wordCount(r.sentences[0]!)).toBe(290);
    expect(wordCount(r.diff!.paper.replace(/…$/, ""))).toBe(10);
  });
});

describe("firstWords", () => {
  it("cuts on words and marks the cut", () => {
    expect(firstWords("a b c d", 2)).toBe("a b…");
    expect(firstWords("a b", 2)).toBe("a b");
    expect(firstWords("  a   b ", 5)).toBe("a b");
  });
});
