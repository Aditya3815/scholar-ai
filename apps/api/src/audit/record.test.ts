import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUDIT_LABELS, readAuditRecords, type AuditRecord } from "./record";

// Every text below is made up. Never put a real student's sentence or a real paper's text in a test.
const PAGE = "Mice that received the compound showed a 38% lower plaque burden after twelve weeks. The effect was not tested in humans.";

function rec(over: Partial<AuditRecord> = {}): AuditRecord {
  return {
    id: "r1",
    split: "tuning",
    source: "synthetic",
    field: "biology",
    claim: "The compound lowers plaque burden in mice.",
    paper: { doi: "10.0000/example", title: "A made-up paper", year: 2020, license: "cc-by", evidence: "full_text", abstract: "A made-up abstract.", pages: [{ page: 1, text: PAGE }] },
    label: "support",
    goldQuotes: ["showed a 38% lower plaque burden"],
    overstatedDiff: null,
    figureTable: false,
    adversarial: null,
    labeller: "owner",
    consentVersion: "synthetic",
    ...over,
  };
}
const line = (r: unknown) => JSON.stringify(r);
const msgs = (e: { message: string }[]) => e.map((x) => x.message).join("\n");

describe("readAuditRecords", () => {
  it("accepts a full-text support record with a gold quote that occurs in its pages", () => {
    const out = readAuditRecords(line(rec()));
    expect(out.errors).toEqual([]);
    expect(out.records).toHaveLength(1);
  });

  it("rejects a gold quote that is not a substring of pages or abstract, without printing the quote", () => {
    const out = readAuditRecords(line(rec({ goldQuotes: ["CANARY-QUOTE that is nowhere in the paper"] })));
    expect(out.records).toHaveLength(0);
    expect(msgs(out.errors)).toContain("goldQuotes");
    expect(msgs(out.errors)).not.toContain("CANARY");
  });

  it("matches a gold quote across line breaks and repeated spaces", () => {
    const out = readAuditRecords(line(rec({ goldQuotes: ["showed a 38%\n  lower plaque   burden"] })));
    expect(out.errors).toEqual([]);
  });

  it("accepts a gold quote that sits in the abstract", () => {
    const out = readAuditRecords(line(rec({ goldQuotes: ["A made-up abstract."] })));
    expect(out.errors).toEqual([]);
  });

  it("requires overstatedDiff exactly when the label is overstated", () => {
    const noDiff = readAuditRecords(line(rec({ label: "overstated", overstatedDiff: null })));
    expect(msgs(noDiff.errors)).toContain("overstatedDiff");
    const extra = readAuditRecords(line(rec({ label: "support", overstatedDiff: { paper: "mice", draft: "humans" } })));
    expect(msgs(extra.errors)).toContain("overstatedDiff");
    const ok = readAuditRecords(line(rec({ label: "overstated", overstatedDiff: { paper: "mice", draft: "humans" } })));
    expect(ok.errors).toEqual([]);
  });

  it("requires pages to be empty when the evidence is the abstract, and a non-empty abstract", () => {
    const withPages = readAuditRecords(line(rec({ paper: { ...rec().paper, evidence: "abstract" } })));
    expect(msgs(withPages.errors)).toContain("pages");
    const noAbstract = readAuditRecords(line(rec({ paper: { ...rec().paper, evidence: "abstract", pages: [], abstract: "" }, goldQuotes: [] , label: "nahi_mila" })));
    expect(msgs(noAbstract.errors)).toContain("abstract");
    const ok = readAuditRecords(line(rec({ paper: { ...rec().paper, evidence: "abstract", pages: [] }, goldQuotes: ["A made-up abstract."] })));
    expect(ok.errors).toEqual([]);
  });

  it("requires pages when the evidence is the full text", () => {
    const out = readAuditRecords(line(rec({ paper: { ...rec().paper, pages: [] } })));
    expect(msgs(out.errors)).toContain("pages");
  });

  it("reports the line number of a bad JSON line and keeps the good ones", () => {
    const out = readAuditRecords([line(rec({ id: "a" })), "{not json", line(rec({ id: "b" }))].join("\n"));
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]?.line).toBe(2);
    expect(out.records.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("skips blank lines but keeps counting them", () => {
    const out = readAuditRecords(["", line(rec({ id: "a" })), "", "oops"].join("\n"));
    expect(out.records).toHaveLength(1);
    expect(out.errors[0]?.line).toBe(4);
  });

  it("rejects an adversarial record labelled support", () => {
    const out = readAuditRecords(line(rec({ adversarial: "negation_flip", label: "support" })));
    expect(msgs(out.errors)).toContain("adversarial");
    const ok = readAuditRecords(line(rec({ adversarial: "negation_flip", label: "ulta" })));
    expect(ok.errors).toEqual([]);
  });

  it("needs a gold quote for support, overstated and ulta, and none for nahi_mila", () => {
    const none = readAuditRecords(line(rec({ label: "support", goldQuotes: [] })));
    expect(msgs(none.errors)).toContain("goldQuotes");
    const some = readAuditRecords(line(rec({ label: "nahi_mila" })));
    expect(msgs(some.errors)).toContain("goldQuotes");
    const ok = readAuditRecords(line(rec({ label: "nahi_mila", goldQuotes: [] })));
    expect(ok.errors).toEqual([]);
  });

  it("reports a repeated id once and keeps the first record", () => {
    const out = readAuditRecords([line(rec({ id: "x" })), line(rec({ id: "x" }))].join("\n"));
    expect(out.records).toHaveLength(1);
    expect(out.errors[0]?.line).toBe(2);
    expect(msgs(out.errors)).toContain("id");
  });

  it("rejects a field it does not know, so a typo cannot silently drop a label", () => {
    const out = readAuditRecords(line({ ...rec(), goldQuote: ["x"] }));
    expect(out.records).toHaveLength(0);
    expect(out.errors).toHaveLength(1);
  });

  it("ties a concierge or donated record to the consent it was given under", () => {
    const bad = readAuditRecords(line(rec({ source: "concierge", consentVersion: "synthetic" })));
    expect(msgs(bad.errors)).toContain("consentVersion");
    const ok = readAuditRecords(line(rec({ source: "concierge", consentVersion: "citation-audit-stage1-v1" })));
    expect(ok.errors).toEqual([]);
    const donated = readAuditRecords(line(rec({ source: "donated", consentVersion: "citation-audit-donate-v1" })));
    expect(donated.errors).toEqual([]);
  });

  it("never puts text from the file into an error message", () => {
    const canary = "CANARY-STUDENT-SENTENCE";
    const out = readAuditRecords([`{"claim": "${canary}", broken`, line({ ...rec(), claim: canary, label: canary, extraKey: canary })].join("\n"));
    expect(out.errors.length).toBeGreaterThanOrEqual(2);
    expect(msgs(out.errors)).not.toContain(canary);
  });

  it("knows exactly four labels", () => {
    expect([...AUDIT_LABELS]).toEqual(["support", "overstated", "ulta", "nahi_mila"]);
  });

  it("accepts the example in docs/pilot/citation-audit/record-format.md, so the doc and the code cannot drift", () => {
    const md = readFileSync(fileURLToPath(new URL("../../../../docs/pilot/citation-audit/record-format.md", import.meta.url)), "utf8");
    const example = /```json\n([\s\S]*?)\n```/.exec(md)?.[1];
    expect(example).toBeTruthy();
    const out = readAuditRecords(example ?? "");
    expect(out.errors).toEqual([]);
    expect(out.records).toHaveLength(1);
  });
});
