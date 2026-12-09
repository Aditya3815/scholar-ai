import type { Complete } from "../../platform/llm/port";

/** The claim finder of a test run: the whole paragraph as one claim, so every marker in it is covered. Only app/stand-ins.ts imports this. */
export const stubAuditClaims: Complete = async (req) => {
  const m = /<paragraph>\n([\s\S]*?)\n<\/paragraph>/.exec(req.user);
  return { json: { claims: m?.[1] ? [{ quote: m[1].trim() }] : [] }, model: "stub-audit-claims" };
};
