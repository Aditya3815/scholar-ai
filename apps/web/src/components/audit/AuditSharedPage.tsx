import { useEffect, useState } from "react";
import type { AuditResult, SharedReport, SharedVerdict } from "@scholar/shared";
import { ApiError } from "../../lib/api/client";
import { fetchSharedReport } from "../../lib/audit-api";
import { evidenceLabel, headline } from "./AuditVerdictCard";
import { COMBINED, LICENSE, PAGE, SENTENCE, SHARED } from "./copy";
import "../../styles/audit.css";

const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
type State = { kind: "loading" } | { kind: "missing" } | { kind: "expired" } | { kind: "failed" } | { kind: "ok"; report: SharedReport; expiresAt: string };

/** A shared verdict as the card's helpers read it: the same words, from what the report holds. */
const asResult = (v: SharedVerdict): AuditResult => ({ ...v, scored: 0, judgeVersion: "", trace: "", sentences: v.sentences.map((text, idx) => ({ idx, text })), paper: null });

function SharedVerdictCard({ v }: { v: SharedVerdict }) {
  const r = asResult(v);
  const h = headline(r, v.fullTextAbsentAllowed);
  return (
    <li className="audit-card" data-tone={h.tone} data-verdict={v.verdict}>
      <p className="audit-marker">{v.marker}</p>
      <p className="audit-verdict" data-tone={h.tone}>{h.text}</p>
      {v.retracted && v.verdict !== "support" && <p className="audit-retracted">{SHARED.retracted}</p>}
      {v.verdict === "overstated" && v.diff && (
        <dl className="audit-diff">
          <dt>{SENTENCE.paper}</dt>
          <dd>{v.diff.paper}</dd>
          <dt>{SENTENCE.draft}</dt>
          <dd>{v.diff.draft}</dd>
        </dl>
      )}
      {v.sentences.length > 0 && v.verdict !== "cannot_check" && v.verdict !== "nahi_mila" && (
        <blockquote className="audit-sentences" aria-label={SENTENCE.passages}>
          {v.sentences.map((s, i) => <p key={i}>{s}</p>)}
        </blockquote>
      )}
      <p className="audit-meta">
        <span>{evidenceLabel(r)}</span>
        {v.evidence !== "unresolved" && <span>{LICENSE(v.license)}</span>}
        {v.doi && <a href={`https://doi.org/${v.doi}`} target="_blank" rel="noopener noreferrer">{SHARED.doi}</a>}
      </p>
    </li>
  );
}

/** The page a report's link opens: read-only, no sign-in. The address is the key, so nothing on this page sends it anywhere (the page's `Referrer-Policy` is `no-referrer`, and links leave with `noreferrer`). */
export function AuditSharedPage({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    const c = new AbortController();
    fetchSharedReport(token, c.signal).then(
      ({ report, expiresAt }) => setState({ kind: "ok", report, expiresAt }),
      (e) => {
        if (c.signal.aborted) return;
        setState({ kind: e instanceof ApiError && e.status === 404 ? "missing" : e instanceof ApiError && e.status === 410 ? "expired" : "failed" });
      },
    );
    return () => c.abort();
  }, [token]);

  return (
    <div className="audit">
      <section className="vhead" aria-labelledby="audit-shared-h">
        <p className="eyebrow">{SHARED.eyebrow}</p>
        <h1 id="audit-shared-h" className="vtitle">{SHARED.title}</h1>
        {state.kind === "ok" && <p className="vsub">{SHARED.by}</p>}
      </section>
      {state.kind === "loading" && <p className="audit-progress" role="status">{SHARED.loading}</p>}
      {(state.kind === "missing" || state.kind === "expired" || state.kind === "failed") && <p className="card audit-gate" role="status">{SHARED[state.kind]}</p>}
      {state.kind === "ok" && (
        <>
          <p className="audit-note">{SHARED.meta(dayOf(state.report.createdAt), state.report.judgeVersion)} · {SHARED.until(dayOf(state.expiresAt))}</p>
          <div className="audit-results">
            {state.report.claims.map((c, ci) => (
              <section key={ci} className="card audit-claim">
                <p className="audit-claim-label">{PAGE.claimLabel}</p>
                <p className="audit-claim-text">{c.text}</p>
                <ul className="audit-cards">{c.verdicts.map((v, vi) => <SharedVerdictCard key={vi} v={v} />)}</ul>
                {c.combined && <p className="audit-combined" data-line={c.combined}>{COMBINED[c.combined]}</p>}
              </section>
            ))}
          </div>
        </>
      )}
      <p className="audit-note"><a href="/citation-audit">{SHARED.own}</a></p>
    </div>
  );
}
