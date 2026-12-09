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

/** Citations one audit runs (the rest wait for the person to choose) and citations one account may check in a day. First values for testing (design 9): Stage 1 sets the cap from drafts. */
export const AUDIT_CAP = 15;
export const AUDIT_DAILY = 30;

/** Which paper a result was made from, and which version of its text: the browser's verdict cache is keyed on both (design 5.2 step 8). `textVersion` is the content hash of a full text read, or "none" for an abstract. */
export type PaperIdent = { doi: string; textVersion: string };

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
  /** The paper the verdict is about; null when the reference named none. */
  paper: PaperIdent | null;
};

/** What the page learns before it starts: whether the audit is on for this account, its limits, the judge version that is running, and whether its accuracy gate is open. */
export type AuditStatus = { on: true; cap: number; daily: number; judgeVersion: string; gateOpen: boolean; fullTextAbsentAllowed: boolean };

/** The answer to "which paper does this reference name, and is its text already read?": no model, no ingest. `textVersion` is null while the paper is not ready. */
export type AuditPeek = { doi: string | null; textVersion: string | null };

/** "This verdict is wrong": what the person may say about why. The default report carries no draft text. */
export const AUDIT_FLAG_CATEGORIES = ["says_support_but_wrong", "says_not_found_but_it_is_there", "wrong_sentence", "wrong_paper", "other"] as const;
export type AuditFlagCategory = (typeof AUDIT_FLAG_CATEGORIES)[number];
export type AuditFlagRequest = {
  /** A random id the page made for this verdict: it means nothing to the server (no hash of the draft is ever sent). */
  verdictId: string;
  doi: string;
  sentenceIdx: number[];
  category: AuditFlagCategory;
  verdict: AuditVerdict;
  evidence: EvidenceKind;
  judgeVersion: string;
  /** Only when the person ticked the box to send their text: the claim as written and a note. */
  text?: { claim: string; note: string };
};
