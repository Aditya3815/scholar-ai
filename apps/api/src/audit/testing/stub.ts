import type { Complete, StreamComplete } from "../../platform/llm/port";

/** The claim finder of a test run: the whole paragraph as one claim, so every marker in it is covered. Only app/stand-ins.ts imports this. */
export const stubAuditClaims: Complete = async (req) => {
  const m = /<paragraph>\n([\s\S]*?)\n<\/paragraph>/.exec(req.user);
  return { json: { claims: m?.[1] ? [{ quote: m[1].trim() }] : [] }, model: "stub-audit-claims" };
};

/** The judge of a test run: "not found" with confidence, so a page of the app shows the whole flow; and the direction check, which says "same". Only app/stand-ins.ts imports this. */
export const stubAuditJudge: StreamComplete = async () => ({ json: { verdict: "nahi_mila", sentence_idx: [], confidence: 0.9 }, model: "stub-audit-judge" });
export const stubAuditDirection: StreamComplete = async () => ({ json: { direction: "same" }, model: "stub-audit-direction" });
