import { oaKey, type AuditResult, type CannotCheckReason, type OaRef, type PaperIdent } from "@scholar/shared";
import type { Embedder, ModelRequest, StreamComplete } from "../platform/llm/port";
import type { PaperForCheck } from "../oa/service";
import type { GateState } from "./gate";
import { AUDIT_DAILY_MAX, chargeSpend, estimateMicroUsd, outcomeRefunds, refundCitation, reserveCitation, underCeiling, type CheckOutcome } from "./allowance";
import { AUDIT_JUDGE_VERSION, judgeCitation, noRelatedNumber } from "./judge";
import { retrieveForClaim } from "./retrieve";

/**
 * One citation, checked (design 5.2 step 6; plan Task 3.4). Stateless: it keeps nothing of the claim, and every dependency is handed in, so what it does with the claim is all in this file
 * and its test. The order is the one that costs least, and nothing that costs is started before the person's allowance is taken:
 *
 *   1. the reference must name one paper            (else "could not check: reference", no allowance, no model)
 *   2. the paper must be readable now               (else "still being read": the browser asks again; no allowance)
 *   3. the day's ceiling and the person's allowance (else "could not check", no model)
 *   4. the figure rule, then the embedding, retrieval and the judge (audit/judge.ts, fail-closed)
 *   5. the accuracy gate by kind of evidence
 *
 * A model call is charged to the day's spend from its size whatever became of it, and the person's allowance is given back only when no model was asked (outcomeRefunds).
 */

export type CheckInput = { claim: string; reference: string };
export type Pending = { pending: true; retryAfterMs: number };
export const RETRY_AFTER_MS = 4000;

export type CheckDeps = {
  db: D1Database;
  userId: string;
  /** "2026-12-09": the day the allowance and the spend are counted on. */
  day: string;
  /** The paper a reference names, or null when it names none (a reference that is not exactly one verified paper). `retracted` is what the reference check knew. */
  resolveReference: (reference: string) => Promise<{ ref: OaRef; retracted: boolean } | null>;
  readPaper: (ref: OaRef, key: string) => Promise<PaperForCheck>;
  embed: Embedder | null;
  judge: StreamComplete;
  direction: StreamComplete;
  gate: GateState & { open: true };
  ceilingUsd: number;
  maxPerDay?: number;
  judgeVersion?: string;
  signal?: AbortSignal;
};

const result = (r: Partial<AuditResult> & Pick<AuditResult, "verdict" | "evidence" | "trace">, judgeVersion: string): AuditResult => ({
  reason: null,
  extractionComplete: true,
  semanticUsed: false,
  sentences: [],
  diff: null,
  n: 0,
  scored: 0,
  license: null,
  retracted: false,
  judgeVersion,
  paper: null,
  ...r,
});
const cannot = (reason: CannotCheckReason, o: Partial<AuditResult> & Pick<AuditResult, "evidence" | "trace">, v: string) => result({ verdict: "cannot_check", reason, ...o }, v);

/** A rough token count of a request: text of three characters a token and a fixed answer, on the high side on purpose (the day's ceiling stops early, never late). */
const tokensOf = (req: ModelRequest) => Math.ceil(((req.system?.length ?? 0) + req.user.length) / 3) + (req.maxTokens ?? 500);

export async function checkCitation(d: CheckDeps, input: CheckInput): Promise<AuditResult | Pending> {
  const version = d.judgeVersion ?? AUDIT_JUDGE_VERSION;

  // 1. the reference
  const resolved = await d.resolveReference(input.reference);
  const key = resolved ? oaKey(resolved.ref) : null;
  if (!resolved || !key || !resolved.ref.doi) return cannot("reference", { evidence: "unresolved", trace: "reference:unresolved" }, version);

  // 2. the paper, now
  const paper = await d.readPaper(resolved.ref, key);
  if (paper.state === "pending") return { pending: true, retryAfterMs: RETRY_AFTER_MS };
  const retracted = resolved.retracted || paper.retracted;
  // which paper and which version of its text this verdict is about: the browser's cache is keyed on it
  const ident: PaperIdent = { doi: resolved.ref.doi, textVersion: paper.state === "ready" ? paper.textVersion : "none" };
  // no full text and no abstract: nothing to read, so the check could not be made (no allowance taken, no model asked)
  if (paper.state === "none") return cannot("check_failed", { evidence: "unresolved", retracted, paper: ident, trace: "paper:no_text" }, version);

  // 3. the ceiling, then the allowance
  if (!(await underCeiling(d.db, d.day, d.ceilingUsd))) return cannot("ceiling", { evidence: paper.state === "ready" ? "full_text" : "abstract", retracted, paper: ident, trace: "ceiling" }, version);
  const evidence = paper.state === "ready" ? ("full_text" as const) : ("abstract" as const);
  if (!(await reserveCitation(d.db, d.userId, d.day, d.maxPerDay ?? AUDIT_DAILY_MAX))) return cannot("allowance", { evidence, retracted, paper: ident, trace: "allowance" }, version);

  let modelStarted = false;
  let outcome: CheckOutcome = "abstained_before_model";
  const meter = (m: StreamComplete): StreamComplete => async (req, h) => {
    modelStarted = true;
    try {
      return await m(req, h);
    } finally {
      await chargeSpend(d.db, d.day, estimateMicroUsd(tokensOf(req))).catch(() => {});
    }
  };
  try {
    const chunks = paper.state === "ready" ? paper.chunks : [{ idx: 1000, page: 1, section: "Abstract", text: paper.abstract, embedding: null }];
    const fullText = chunks.map((c) => c.text).join("\n");

    // 4a. the figure rule: before any model is asked, so no embedding is spent on a claim that cannot be settled
    if (noRelatedNumber(input.claim, fullText)) {
      return cannot("figure_table", { evidence, retracted, paper: ident, license: paper.state === "ready" ? paper.license : null, trace: `${evidence}:figure_rule` }, version);
    }

    // 4b. retrieval: from a whole paper, the union of the meaning ranking and the word ranking; an abstract is one passage and is shown whole
    let vec: number[] | null = null;
    if (paper.state === "ready" && d.embed) {
      modelStarted = true;
      try {
        vec = (await d.embed([input.claim]))[0] ?? null;
      } catch {
        vec = null; // the words alone choose the passages, and "not found" is then not trusted (judge.ts)
      }
      await chargeSpend(d.db, d.day, estimateMicroUsd(Math.ceil(input.claim.length / 3) + 50)).catch(() => {});
    }
    const got = retrieveForClaim(input.claim, vec, chunks, { pages: paper.state === "ready" ? paper.pages : null });
    // an abstract was shown whole: nothing was left unranked, so "not found" in it is as good as it gets
    const semanticUsed = paper.state === "ready" ? got.semanticUsed : true;

    // 4c. the judge
    const out = await judgeCitation({ claim: input.claim, passages: got.passages, fullText, evidence, semanticUsed, judge: meter(d.judge), direction: meter(d.direction) });
    let { verdict, reason, sentences, diff } = out;

    // A text that did not read in full cannot show that something is absent from it.
    if (verdict === "nahi_mila" && evidence === "full_text" && !got.extractionComplete) {
      verdict = "cannot_check";
      reason = "weak_evidence";
      sentences = [];
      diff = null;
    }
    // 5. the accuracy gate, by the kind of evidence: where its hard gate has not passed, a "support" or "overstated" is not shown
    if ((verdict === "support" || verdict === "overstated") && !d.gate.hard[evidence]) {
      verdict = "cannot_check";
      reason = "weak_evidence";
      sentences = [];
      diff = null;
    }

    outcome = d.signal?.aborted ? "aborted" : reason === "check_failed" ? "judge_failed" : reason === "allowance" ? "quota" : modelStarted ? "judged" : "abstained_before_model";
    return result(
      {
        verdict,
        reason: verdict === "cannot_check" ? reason : null,
        evidence,
        extractionComplete: got.extractionComplete,
        semanticUsed,
        sentences,
        diff,
        n: got.n,
        scored: got.scored,
        license: paper.state === "ready" ? paper.license : null,
        retracted,
        paper: ident,
        trace: `${evidence}:n=${got.n}/${got.scored}:sem=${semanticUsed ? 1 : 0}:${verdict}${reason ? `:${reason}` : ""}`,
      },
      version,
    );
  } catch (e) {
    outcome = modelStarted ? "judge_failed" : "abstained_before_model";
    throw e;
  } finally {
    if (outcomeRefunds(outcome)) await refundCitation(d.db, d.userId, d.day).catch(() => {});
  }
}
