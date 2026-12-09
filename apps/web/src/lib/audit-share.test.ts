import { describe, expect, it } from "vitest";
import type { AuditResult } from "@scholar/shared";
import { buildShareRequest, type ShareCard } from "./audit-share";
import type { AuditItem, AuditPlan } from "./audit-run";

const res = (over: Partial<AuditResult> = {}): AuditResult => ({
  verdict: "support", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, sentences: [{ idx: 3, text: "The paper says so." }], diff: null, n: 8, scored: 50, license: "CC-BY-4.0", retracted: false, judgeVersion: "aj-0000000000000001", trace: "t",
  paper: { doi: "10.1000/a", textVersion: "h" }, ...over,
});
const item = (id: number, claimIdx: number, marker = `[${id + 1}]`): AuditItem => ({ id, claimIdx, claim: `claim ${claimIdx}`, marker, plan: "run", reference: `ref ${id}`, refKey: `k${id}`, candidates: [] }) as AuditItem;
const plan = (claims: { text: string; itemIds: number[] }[]): AuditPlan => ({ claims, items: [], scheduled: 0 }) as unknown as AuditPlan;
const card = (result: AuditResult | null, fullTextAbsentAllowed = false): ShareCard => ({ result, fullTextAbsentAllowed });

describe("what 'Share' sends", () => {
  it("each claim with its checked verdicts, in the order of the draft", () => {
    const items = [item(0, 0), item(1, 1), item(2, 1)];
    const req = buildShareRequest("aj-0000000000000001", plan([{ text: "first", itemIds: [0] }, { text: "second", itemIds: [1, 2] }]), items, new Map([[0, card(res())], [1, card(res({ verdict: "nahi_mila", sentences: [] }), true)], [2, card(res({ paper: { doi: "10.1000/b", textVersion: "h" } }))]]), new Map([[1, "together_not_full" as const]]))!;
    expect(req.claims.map((c) => c.text)).toEqual(["first", "second"]);
    expect(req.claims[1]!.verdicts.map((v) => [v.marker, v.verdict, v.doi, v.fullTextAbsentAllowed])).toEqual([["[2]", "nahi_mila", "10.1000/a", true], ["[3]", "support", "10.1000/b", false]]);
    expect(req.claims[1]!.combined).toBe("together_not_full");
    expect(req.claims[0]!.combined).toBeNull();
    expect(req.claims[0]!.verdicts[0]!.sentences).toEqual(["The paper says so."]);
  });
  it("leaves out a citation that was never checked, and a claim with none", () => {
    const items = [item(0, 0), item(1, 1)];
    const req = buildShareRequest("aj-0000000000000001", plan([{ text: "a", itemIds: [0] }, { text: "b", itemIds: [1] }]), items, new Map([[0, card(res())], [1, card(null)]]), new Map())!;
    expect(req.claims.map((c) => c.text)).toEqual(["a"]);
    expect(buildShareRequest("aj-0000000000000001", plan([{ text: "b", itemIds: [1] }]), items, new Map([[1, card(null)]]), new Map())).toBeNull();
  });
  it("a combined line is 'some unchecked' when one of the claim's verdicts is missing", () => {
    const items = [item(0, 0), item(1, 0)];
    const req = buildShareRequest("aj-0000000000000001", plan([{ text: "a", itemIds: [0, 1] }]), items, new Map([[0, card(res())], [1, card(null)]]), new Map([[0, "together_support" as const]]))!;
    expect(req.claims[0]!.combined).toBe("some_unchecked");
  });
  it("keeps to what the server accepts: a long marker, long sentences, more than 5 of them", () => {
    const long = "w ".repeat(1200);
    const items = [item(0, 0, "(" + "A".repeat(200) + ")")];
    const req = buildShareRequest("aj-0000000000000001", plan([{ text: "a", itemIds: [0] }]), items, new Map([[0, card(res({ sentences: Array.from({ length: 8 }, (_, i) => ({ idx: i, text: long })), diff: { paper: long, draft: long }, verdict: "overstated" }))]]), new Map())!;
    const v = req.claims[0]!.verdicts[0]!;
    expect(v.marker.length).toBe(80);
    expect(v.sentences).toHaveLength(5);
    expect(v.sentences.every((s) => s.length <= 1500)).toBe(true);
    expect(v.diff!.paper.length).toBeLessThanOrEqual(1500);
  });
  it("carries no field the server does not read, and the id of no account", () => {
    const req = buildShareRequest("aj-0000000000000001", plan([{ text: "a", itemIds: [0] }]), [item(0, 0)], new Map([[0, card(res())]]), new Map())!;
    expect(Object.keys(req).sort()).toEqual(["claims", "judgeVersion"]);
    expect(Object.keys(req.claims[0]!.verdicts[0]!).sort()).toEqual(["diff", "doi", "evidence", "extractionComplete", "fullTextAbsentAllowed", "license", "marker", "n", "reason", "retracted", "semanticUsed", "sentences", "verdict"]);
  });
});
