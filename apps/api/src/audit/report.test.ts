import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { auditRecordSchema, type AuditRecord } from "./record";
import { formatPilotReport, formatRecordErrors, formatSkip, safeErrorLine, tally, type PerRecord } from "./report";
import { gateResult, pilotDecision } from "./stats";

const CANARIES = ["CANARY-CLAIM", "CANARY-TITLE", "CANARY-ABS", "CANARY-PAGE", "CANARY-GOLD"];

function record(id: string, over: Partial<AuditRecord> = {}): AuditRecord {
  return auditRecordSchema.parse({
    id,
    split: "tuning",
    source: "synthetic",
    field: "cs",
    claim: "CANARY-CLAIM dropout reduced error.",
    paper: { doi: null, title: "CANARY-TITLE", year: 2020, license: null, evidence: "full_text", abstract: "CANARY-ABS short.", pages: [{ page: 1, text: "CANARY-PAGE CANARY-GOLD dropout reduced error." }] },
    label: "support",
    goldQuotes: ["CANARY-GOLD dropout reduced error."],
    overstatedDiff: null,
    figureTable: false,
    adversarial: null,
    labeller: "owner",
    consentVersion: "synthetic",
    ...over,
  });
}

function row(over: Partial<PerRecord> = {}): PerRecord {
  return { id: "r1", label: "support", verdict: "support", reason: null, recallHit: true, evidence: "full_text", adversarial: false, synthetic: false, ...over };
}

describe("formatPilotReport", () => {
  it("never prints claim or paper text in the report", () => {
    const records = [record("r1"), record("r2", { label: "ulta" }), record("r3", { label: "nahi_mila", goldQuotes: [] })];
    // the records exist with canaries in every text field; what the report is built from is only what was decided about them
    expect(JSON.stringify(records)).toContain("CANARY-CLAIM");
    const perRecord: PerRecord[] = [row({ id: "r1" }), row({ id: "r2", label: "ulta", verdict: "ulta" }), row({ id: "r3", label: "nahi_mila", verdict: "cannot_check", reason: "weak_evidence" })];
    const counts = tally(perRecord);
    const text = formatPilotReport({ decision: pilotDecision(counts), counts, perRecord });
    for (const c of CANARIES) expect(text).not.toContain(c);
    for (const id of ["r1", "r2", "r3"]) expect(text).toContain(id);
    expect(text).toContain(pilotDecision(counts));
  });

  it("states the gate numbers it decided on", () => {
    const perRecord = Array.from({ length: 10 }, (_, i) => row({ id: `s${i}` }));
    const text = formatPilotReport({ decision: "need_60", counts: tally(perRecord), perRecord });
    expect(text).toMatch(/need_60/);
    expect(text).toMatch(/support pairs: 10/);
  });

  it("prints a skip notice that has no text in it", () => {
    expect(formatSkip()).toBe("AUDIT_EVAL_DIR not set: nothing run");
  });
});

describe("safeErrorLine", () => {
  it("prints only the id and the error name for a failure", () => {
    const e = Object.assign(new Error("judge said: CANARY-PAGE …"), { name: "SchemaError", cause: "CANARY-CLAIM" });
    expect(safeErrorLine("r2", e)).toBe("r2: SchemaError");
  });
  it("prints UnknownError for a value that is not an Error", () => {
    expect(safeErrorLine("r2", "CANARY-CLAIM")).toBe("r2: UnknownError");
    expect(safeErrorLine("r2", { name: "CANARY-CLAIM" })).toBe("r2: UnknownError");
    expect(safeErrorLine("r2", null)).toBe("r2: UnknownError");
  });
  it("does not print an error name that is not a plain identifier", () => {
    expect(safeErrorLine("r2", Object.assign(new Error("x"), { name: "CANARY-CLAIM said: hello there" }))).toBe("r2: UnknownError");
  });
});

describe("formatRecordErrors", () => {
  it("lists file, line and rule", () => {
    expect(formatRecordErrors("a.jsonl", [{ line: 3, message: "overstatedDiff is required exactly when label is overstated" }])).toBe("a.jsonl: line 3: overstatedDiff is required exactly when label is overstated");
  });
  it("is empty when there is nothing wrong", () => {
    expect(formatRecordErrors("a.jsonl", [])).toBe("");
  });
});

describe("tally", () => {
  const rows: PerRecord[] = [
    row({ id: "a", label: "ulta", verdict: "support" }), // wrong support, full text
    row({ id: "b", label: "nahi_mila", verdict: "nahi_mila", evidence: "abstract", recallHit: true }),
    row({ id: "c", label: "ulta", verdict: "ulta", evidence: "abstract" }),
    row({ id: "d", label: "support", verdict: "ulta" }), // false alarm, full text
    row({ id: "e", label: "support", verdict: "cannot_check", reason: "weak_evidence" }), // not a false alarm: coverage
    row({ id: "f", label: "support", verdict: "support", evidence: "abstract" }),
    row({ id: "g", label: "overstated", verdict: "support" }), // overstated as support
    row({ id: "h", label: "overstated", verdict: "overstated" }),
    row({ id: "i", label: "ulta", verdict: "cannot_check", reason: "figure_table" }),
    row({ id: "j", label: "ulta", verdict: "support", adversarial: true, recallHit: false }),
    row({ id: "k", label: "support", verdict: "support", synthetic: true }),
  ];
  const c = tally(rows);

  it("counts gold-unsupported and wrong supports per evidence kind", () => {
    expect(c.byEvidence.full_text).toMatchObject({ goldUnsupported: 3, falseSupport: 2 }); // a, i, j; a and j called support
    expect(c.byEvidence.abstract).toMatchObject({ goldUnsupported: 2, falseSupport: 0 }); // b, c
  });
  it("counts support pairs and false alarms per evidence kind, and leaves cannot_check out of the alarms", () => {
    expect(c.byEvidence.full_text).toMatchObject({ support: 3, falseAlarm: 1 }); // support pairs d, e, k; only d is an alarm
    expect(c.byEvidence.abstract).toMatchObject({ support: 1, falseAlarm: 0 }); // f
  });
  it("counts overstated read as support", () => {
    expect(c.overstated).toBe(2);
    expect(c.overstatedAsSupport).toBe(1);
  });
  it("counts coverage over full-text claims, with figure/table apart", () => {
    expect(c.fullTextClaims).toBe(rows.filter((r) => r.evidence === "full_text").length);
    expect(c.fullTextCannotCheck).toBe(1); // e only
    expect(c.figureTable).toBe(1); // i
  });
  it("counts recall over pairs that have a gold line, and adversarial false supports", () => {
    expect(c.recallPairs).toBe(rows.filter((r) => r.label !== "nahi_mila").length);
    expect(c.recallMiss).toBe(1);
    expect(c.adversarialFalseSupport).toBe(1);
  });
  it("reports the synthetic share of each class", () => {
    expect(c.syntheticShare.support).toBeCloseTo(1 / 4, 10); // k of a, f, d, e, k -> 1 of 5? see test below
  });
  it("feeds the gate and the pilot decision without throwing", () => {
    expect(() => gateResult(c)).not.toThrow();
    expect(pilotDecision(c)).toBe("need_60");
  });
  it("gives a class that has no records a synthetic share of 0", () => {
    expect(tally([row()]).syntheticShare.ulta).toBe(0);
  });
});

describe("the pilot harness", () => {
  const source = readFileSync(fileURLToPath(new URL("../../eval/audit-pilot.eval.ts", import.meta.url)), "utf8");

  it("routes all console output through report.ts", () => {
    expect(source).toMatch(/console\./); // the check below is not vacuous
    expect(source).not.toMatch(/console\.(log|error|warn|info|debug|trace)\((?!formatPilotReport|safeErrorLine|formatRecordErrors|formatSkip)/);
  });
  it("writes nothing to stdout or stderr by another way", () => {
    expect(source).not.toMatch(/process\.(stdout|stderr)|console\.(table|dir)|\bprintf\b/);
  });
  it("saves only what PerRecord and the counts hold", () => {
    expect(source).not.toMatch(/\.claim\b[^\n]*(writeFileSync|JSON\.stringify)|(writeFileSync|JSON\.stringify)[^\n]*\.claim\b/);
  });
});
