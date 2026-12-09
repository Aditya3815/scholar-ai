import type { AuditResult, AuditShareRequest, SharedClaim, SharedVerdict } from "@scholar/shared";
import type { CombineLine } from "./audit-api";
import type { AuditItem, AuditPlan } from "./audit-run";

/**
 * What the page sends when the person presses "Share": every claim with the verdicts that are final, in the order of the draft. A citation that was never checked (waiting past the cap) has no verdict
 * and is left out. The server cuts the paper's lines to what the licence allows and takes the licence from its own record; this builds only the request.
 */
export type ShareCard = { result: AuditResult | null; fullTextAbsentAllowed: boolean };

export function buildShareRequest(judgeVersion: string, plan: AuditPlan, items: AuditItem[], cards: ReadonlyMap<number, ShareCard>, combined: ReadonlyMap<number, CombineLine>): AuditShareRequest | null {
  const claims: SharedClaim[] = [];
  plan.claims.forEach((claim, ci) => {
    const verdicts: SharedVerdict[] = [];
    for (const id of claim.itemIds) {
      const card = cards.get(id);
      const item = items[id];
      const r = card?.result;
      if (!r || !item) continue;
      verdicts.push({
        marker: item.marker.slice(0, 80),
        verdict: r.verdict,
        reason: r.reason,
        evidence: r.evidence,
        extractionComplete: r.extractionComplete,
        semanticUsed: r.semanticUsed,
        n: r.n,
        license: r.license,
        retracted: r.retracted,
        doi: r.paper?.doi ?? null,
        sentences: r.sentences.slice(0, 5).map((s) => s.text.slice(0, 1500)),
        diff: r.diff && { paper: r.diff.paper.slice(0, 1500), draft: r.diff.draft.slice(0, 1500) },
        fullTextAbsentAllowed: card.fullTextAbsentAllowed,
      });
    }
    if (verdicts.length) claims.push({ text: claim.text, combined: verdicts.length === claim.itemIds.length ? (combined.get(ci) ?? null) : (combined.has(ci) ? "some_unchecked" : null), verdicts });
  });
  return claims.length ? { judgeVersion, claims } : null;
}
