import type { AuditVerdict, CannotCheckReason, EvidenceKind } from "./vocab/audit";

/**
 * The shareable report of the Citation Audit (design 5.5). The only place the audit keeps a draft's words, and only when the person chooses to share: the report goes to R2, its link is a token whose
 * hash is all the database keeps, and it expires. What a report may hold of the papers' own text is limited by the paper's licence (`capSnapshot`).
 */

export const SHARE_EXPIRY_DAYS = 30;
/** Links a person may have open at once. */
export const SHARE_MAX_ACTIVE = 20;
export const SHARE_MAX_CLAIMS = 60;
export const SHARE_MAX_VERDICTS_PER_CLAIM = 15;
export const SHARE_MAX_TEXT_CHARS = 1500;

/** The limits on a paper's own words in a shared report (design 5.5; the plan's "Source line cap"). */
export const SOURCE_CAPS = {
  /** a verdict on a CC BY or CC0 paper: at most this many source sentences */
  openSentences: 2,
  /** any other licence, or none known: one sentence of at most `otherWords` words, with the paper's DOI */
  otherSentences: 1,
  otherWords: 40,
  /** in one report, from one paper, in all */
  paperWords: 300,
} as const;

export type SharedCombined = "together_support" | "together_not_full" | "some_unchecked";

export type SharedVerdict = {
  /** how the draft cites it, e.g. "[3]" */
  marker: string;
  verdict: AuditVerdict;
  reason: CannotCheckReason | null;
  evidence: EvidenceKind;
  extractionComplete: boolean;
  /** the passages were chosen by meaning (not by words alone): "not found" may say more only then */
  semanticUsed: boolean;
  /** how many passages the judge was shown */
  n: number;
  /** the paper's licence: set by the server from its own record, never taken from the sender */
  license: string | null;
  retracted: boolean;
  doi: string | null;
  /** the lines the verdict rests on: the text of the paper, so they are what `capSnapshot` limits */
  sentences: string[];
  diff: { paper: string; draft: string } | null;
  /** the server said, when the verdict was made, that "not found in the whole paper" may be written */
  fullTextAbsentAllowed: boolean;
};

export type SharedClaim = { text: string; combined: SharedCombined | null; verdicts: SharedVerdict[] };

export type SharedReport = { v: 1; createdAt: string; judgeVersion: string; claims: SharedClaim[] };

/** What the page sends to be shared: the report without what only the server sets (the date, the licences). */
export type AuditShareRequest = { judgeVersion: string; claims: SharedClaim[] };
export type AuditShareReply = { id: string; token: string; expiresAt: string };
export type AuditShareListItem = { id: string; createdAt: string; expiresAt: string };

/** CC BY (any version) and CC0 only: CC BY-NC, BY-SA, BY-ND and the rest are "other". */
const OPEN = /^(?:cc[-_ ]?by(?:[-_ ]?\d(?:\.\d)?)?|cc[-_ ]?0(?:[-_ ]?\d(?:\.\d)?)?)$/i;
export const isOpenLicense = (license: string | null): boolean => !!license && OPEN.test(license.trim());

const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);
export const wordCount = (s: string): number => words(s).length;
/** The first `n` words of `s`, and "…" when something was cut. */
export function firstWords(s: string, n: number): string {
  const w = words(s);
  return w.length <= n ? w.join(" ") : `${w.slice(0, Math.max(0, n)).join(" ")}…`;
}

/**
 * The report as it may be shared: every verdict keeps its own facts, and its lines from the paper are cut to what the licence allows. A CC BY or CC0 paper: at most 2 sentences a verdict; any other, or
 * an unknown licence: one sentence of at most 40 words, and only where the verdict has the paper's DOI to link; and from one paper at most 300 words in the whole report. The words a paper's lines
 * use up are counted over its verdicts in the order they come. The phrase of the paper in an "overstated" verdict is the paper's text too: at most 40 words, and counted.
 */
export function capSnapshot(report: SharedReport): SharedReport {
  const used = new Map<string, number>();
  let anon = 0;
  return {
    ...report,
    claims: report.claims.map((claim) => ({
      ...claim,
      verdicts: claim.verdicts.map((v) => {
        const open = isOpenLicense(v.license);
        const paper = v.doi ?? `\u0000${anon++}`;
        let left = SOURCE_CAPS.paperWords - (used.get(paper) ?? 0);
        const take = (text: string, limit: number): string | null => {
          if (left <= 0) return null;
          const cut = firstWords(text, Math.min(limit, left));
          const n = wordCount(cut.replace(/…$/, ""));
          if (n === 0) return null;
          left -= n;
          return cut;
        };
        const may = open || v.doi !== null;
        const kept: string[] = [];
        if (may) {
          const max = open ? SOURCE_CAPS.openSentences : SOURCE_CAPS.otherSentences;
          for (const s of v.sentences.slice(0, max)) {
            const t = take(s, open ? Infinity : SOURCE_CAPS.otherWords);
            if (t !== null) kept.push(t);
          }
        }
        let diff = v.diff;
        if (diff) {
          const t = may ? take(diff.paper, SOURCE_CAPS.otherWords) : null;
          diff = t === null ? null : { ...diff, paper: t };
        }
        used.set(paper, SOURCE_CAPS.paperWords - left);
        return { ...v, sentences: kept, diff };
      }),
    })),
  };
}
