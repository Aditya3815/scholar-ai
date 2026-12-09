/** The words of the Citation Audit's verdicts (design 5.4): what a check can answer, why it may not, and what it read. Imports nothing; `audit.ts` and the shared report use them. */
export const AUDIT_VERDICTS = ["support", "overstated", "ulta", "nahi_mila", "cannot_check"] as const;
export type AuditVerdict = (typeof AUDIT_VERDICTS)[number];

/** Why a citation could not be checked. Always shown with a `cannot_check`. */
export type CannotCheckReason = "check_failed" | "weak_evidence" | "allowance" | "ceiling" | "reference" | "figure_table" | "pending_too_long";

/** What was read: the paper's full text, its abstract only, or nothing (the reference did not resolve). */
export type EvidenceKind = "full_text" | "abstract" | "unresolved";
