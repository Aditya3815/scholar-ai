/**
 * Citation Audit: the verdicts and the result of checking one citation (design 5.4). Shared by the server routes and the browser page, which keeps the verdict cache.
 * `AuditResult` holds the sentence the verdict rests on and what was read, never the draft.
 */
export const AUDIT_VERDICTS = ["support", "overstated", "ulta", "nahi_mila", "cannot_check"] as const;
export type AuditVerdict = (typeof AUDIT_VERDICTS)[number];

/** Why a citation could not be checked. Always shown with a `cannot_check`. */
export type CannotCheckReason = "check_failed" | "weak_evidence" | "allowance" | "ceiling" | "reference" | "figure_table" | "pending_too_long";

/** What was read: the paper's full text, its abstract only, or nothing (the reference did not resolve). */
export type EvidenceKind = "full_text" | "abstract" | "unresolved";

export type AuditResult = {
  verdict: AuditVerdict;
  reason: CannotCheckReason | null;
  evidence: EvidenceKind;
  extractionComplete: boolean;
  semanticUsed: boolean;
  /** The passages the verdict rests on, as the paper has them. */
  sentences: { idx: number; text: string }[];
  /** For `overstated`: what the paper says and what the draft says. */
  diff: { paper: string; draft: string } | null;
  /** The passages the judge was shown, and how many the paper has in all. */
  n: number;
  scored: number;
  license: string | null;
  retracted: boolean;
  judgeVersion: string;
  trace: string;
};
