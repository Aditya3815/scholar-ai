import type { AuditVerdict, CannotCheckReason } from "@scholar/shared";
import { AUDIT_LABELS, type AuditLabel } from "./record";
import { gateResult, type Evidence, type GateCounts, type Stratum } from "./stats";

/**
 * What the pilot harness may print or save (design 7.2, plan 2.4): ids, labels, verdicts and counts, and nothing of a claim, a paper or a passage. The harness reads private
 * students' text; every line it writes to the console goes through a function of this file (report.test.ts reads the harness's source to check it), and what it saves is `PerRecord`.
 */
export type PerRecord = {
  id: string;
  label: AuditLabel;
  verdict: AuditVerdict;
  reason: CannotCheckReason | null;
  /** A gold quote was inside the passages the judge was shown. Meaningless (true) for a pair with no gold line. */
  recallHit: boolean;
  evidence: Evidence;
  adversarial: boolean;
  synthetic: boolean;
};

const WRONG_FOR_SUPPORT: readonly AuditVerdict[] = ["ulta", "nahi_mila", "overstated"];

/** The counts the gates and the pilot decision are read from, from what the judge said about each labelled pair. */
export function tally(rows: readonly PerRecord[]): GateCounts {
  const stratum = (): Stratum => ({ goldUnsupported: 0, falseSupport: 0, support: 0, falseAlarm: 0 });
  const byEvidence: Record<Evidence, Stratum> = { full_text: stratum(), abstract: stratum() };
  const c: GateCounts = {
    byEvidence,
    overstated: 0,
    overstatedAsSupport: 0,
    fullTextClaims: 0,
    fullTextCannotCheck: 0,
    figureTable: 0,
    recallPairs: 0,
    recallMiss: 0,
    adversarialFalseSupport: 0,
    syntheticShare: { support: 0, overstated: 0, ulta: 0, nahi_mila: 0 },
  };
  const inClass: Record<AuditLabel, number> = { support: 0, overstated: 0, ulta: 0, nahi_mila: 0 };
  const synthetic: Record<AuditLabel, number> = { support: 0, overstated: 0, ulta: 0, nahi_mila: 0 };

  for (const r of rows) {
    const s = byEvidence[r.evidence];
    if (r.label === "ulta" || r.label === "nahi_mila") {
      s.goldUnsupported++;
      if (r.verdict === "support") s.falseSupport++;
    } else if (r.label === "support") {
      s.support++;
      if (WRONG_FOR_SUPPORT.includes(r.verdict)) s.falseAlarm++;
    } else {
      c.overstated++;
      if (r.verdict === "support") c.overstatedAsSupport++;
    }
    if (r.evidence === "full_text") {
      c.fullTextClaims++;
      if (r.verdict === "cannot_check") {
        if (r.reason === "figure_table") c.figureTable++;
        else c.fullTextCannotCheck++;
      }
    }
    if (r.label !== "nahi_mila") {
      c.recallPairs++;
      if (!r.recallHit) c.recallMiss++;
    }
    if (r.adversarial && r.verdict === "support") c.adversarialFalseSupport++;
    inClass[r.label]++;
    if (r.synthetic) synthetic[r.label]++;
  }
  for (const l of AUDIT_LABELS) c.syntheticShare[l] = inClass[l] ? synthetic[l] / inClass[l] : 0;
  return c;
}

const pct = (x: number | undefined) => (x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`);

export function formatPilotReport(r: { decision: string; counts: GateCounts; perRecord: readonly Pick<PerRecord, "id" | "label" | "verdict" | "reason" | "recallHit">[] }): string {
  const { counts: c } = r;
  const ft = c.byEvidence.full_text;
  const ab = c.byEvidence.abstract;
  let numbers: Record<string, number> = {};
  try {
    numbers = gateResult(c).numbers;
  } catch {
    // counts that cannot exist are shown as they are; the decision line is the harness's
  }
  const lines = [
    `Pilot decision: ${r.decision}`,
    `gold-unsupported pairs: ${ft.goldUnsupported + ab.goldUnsupported} (full_text ${ft.goldUnsupported}, abstract ${ab.goldUnsupported}); called support: ${ft.falseSupport + ab.falseSupport} (full_text ${ft.falseSupport}, abstract ${ab.falseSupport})`,
    `support pairs: ${ft.support + ab.support} (full_text ${ft.support}, abstract ${ab.support}); called ulta, nahi_mila or overstated: ${ft.falseAlarm + ab.falseAlarm}`,
    `overstated pairs: ${c.overstated}; called support: ${c.overstatedAsSupport}`,
    `full-text claims: ${c.fullTextClaims}; cannot_check: ${c.fullTextCannotCheck} (${pct(numbers["coverage.rate"])}); figure/table abstains: ${c.figureTable}`,
    `retrieval: ${c.recallPairs} pairs with a gold line, ${c.recallMiss} outside the passages sent (recall lower bound ${pct(numbers["recall.lower"])})`,
    `adversarial pairs called support: ${c.adversarialFalseSupport}`,
    `synthetic share: ${AUDIT_LABELS.map((l) => `${l} ${pct(c.syntheticShare[l])}`).join(", ")}`,
    "per record:",
    ...r.perRecord.map((p) => `  ${p.id}  ${p.label} -> ${p.verdict}${p.reason ? ` (${p.reason})` : ""}${p.label !== "nahi_mila" ? (p.recallHit ? "  recall hit" : "  recall MISS") : ""}`),
  ];
  return lines.join("\n");
}

/** One line for a failure: the record's id and the error's name, never its message, cause or stack: a model error can hold the passage or the claim. */
export function safeErrorLine(recordId: string, e: unknown): string {
  const name = e instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(e.name) ? e.name : "UnknownError";
  return `${recordId}: ${name}`;
}

/** The record reader's complaints (record.ts): a path and a rule, never the record's text. */
export function formatRecordErrors(file: string, errors: readonly { line: number; message: string }[]): string {
  return errors.map((e) => `${file}: line ${e.line}: ${e.message}`).join("\n");
}

export const formatSkip = (): string => "AUDIT_EVAL_DIR not set: nothing run";
