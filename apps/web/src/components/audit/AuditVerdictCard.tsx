import { useId, useRef, useState } from "react";
import { AUDIT_FLAG_CATEGORIES, type AuditFlagCategory, type AuditResult } from "@scholar/shared";
import { sendAuditFlag } from "../../lib/audit-api";
import type { AuditItem } from "../../lib/audit-run";
import { EVIDENCE, FLAG, INCOMPLETE_TEXT, LICENSE, PAGE, REASON, RETRACTED_SUPPORT, SENTENCE, VERDICT, notFoundLine } from "./copy";

export type CardState = { result: AuditResult | null; fullTextAbsentAllowed: boolean; cached: boolean; busy: boolean };

/** What was read, in a few words: full text, only the abstract, nothing (the reference did not resolve), and "incomplete text" when part of the paper could not be read. */
export function evidenceLabel(r: AuditResult): string {
  const base = EVIDENCE[r.evidence];
  return r.evidence === "full_text" && !r.extractionComplete ? `${base} (${INCOMPLETE_TEXT})` : base;
}

/** The headline of a verdict. A retracted paper is never a plain "support". */
export function headline(r: AuditResult, fullTextAbsentAllowed: boolean): { text: string; tone: "ok" | "warn" | "bad" | "none" } {
  if (r.verdict === "support") return r.retracted ? { text: RETRACTED_SUPPORT, tone: "bad" } : { text: VERDICT.support, tone: "ok" };
  if (r.verdict === "nahi_mila") return { text: notFoundLine(r, fullTextAbsentAllowed), tone: "warn" };
  if (r.verdict === "cannot_check") return { text: `${VERDICT.cannot_check}${r.reason ? ` (${REASON[r.reason]})` : ""}`, tone: "none" };
  return { text: VERDICT[r.verdict], tone: "bad" };
}

function FlagForm({ result, claim, onDone }: { result: AuditResult; claim: string; onDone: () => void }) {
  const id = useId();
  const verdictId = useRef(crypto.randomUUID());
  const [category, setCategory] = useState<AuditFlagCategory>("says_support_but_wrong");
  const [withText, setWithText] = useState(false);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  if (!result.paper) return null;
  const send = async () => {
    setState("sending");
    try {
      await sendAuditFlag({
        verdictId: verdictId.current,
        doi: result.paper!.doi,
        sentenceIdx: result.sentences.map((s) => s.idx),
        category,
        verdict: result.verdict,
        evidence: result.evidence,
        judgeVersion: result.judgeVersion,
        // the draft's words go only when the person chose to send them with this separate box
        ...(withText ? { text: { claim, note: note.trim().slice(0, 500) } } : {}),
      });
      setState("sent");
    } catch {
      setState("failed");
    }
  };
  if (state === "sent") return <p className="audit-flag-done" role="status">{FLAG.sent}</p>;
  return (
    <fieldset className="audit-flag" disabled={state === "sending"}>
      <legend>{FLAG.ask}</legend>
      {AUDIT_FLAG_CATEGORIES.map((c) => (
        <label key={c} className="audit-flag-opt">
          <input type="radio" name={`${id}-cat`} checked={category === c} onChange={() => setCategory(c)} />
          {FLAG.categories[c]}
        </label>
      ))}
      <label className="audit-flag-opt audit-flag-text">
        <input type="checkbox" checked={withText} onChange={(e) => setWithText(e.target.checked)} />
        {FLAG.textBox}
      </label>
      {withText && <textarea className="audit-flag-note" aria-label={FLAG.note} placeholder={FLAG.note} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      {state === "failed" && <p className="audit-flag-fail" role="alert">{FLAG.failed}</p>}
      <div className="audit-flag-actions">
        <button type="button" className="btn btn-primary" onClick={() => void send()}>{FLAG.send}</button>
        <button type="button" className="btn btn-ghost" onClick={onDone}>{FLAG.cancel}</button>
      </div>
    </fieldset>
  );
}

export function AuditVerdictCard({ item, state, onCheck, onChoose }: { item: AuditItem; state: CardState; onCheck: () => void; onChoose: (key: string) => void }) {
  const [flagging, setFlagging] = useState(false);
  const r = state.result;
  if (!r) {
    return (
      <li className="audit-card" data-tone="none" aria-busy={state.busy}>
        <p className="audit-marker">{item.marker}</p>
        {item.plan === "over_cap" ? (
          <>
            <p className="audit-verdict">{PAGE.overCapItem}</p>
            <button type="button" className="btn btn-ghost" disabled={state.busy} onClick={onCheck}>{PAGE.chooseOver}</button>
          </>
        ) : (
          <p className="audit-verdict" role="status">{PAGE.checking}</p>
        )}
      </li>
    );
  }
  const h = headline(r, state.fullTextAbsentAllowed);
  const unresolved = item.plan === "no_reference";
  return (
    <li className="audit-card" data-tone={h.tone} data-verdict={r.verdict} aria-busy={state.busy}>
      <p className="audit-marker">{item.marker}</p>
      <p className="audit-verdict" data-tone={h.tone}>{h.text}</p>
      {r.retracted && r.verdict !== "support" && <p className="audit-retracted">Yeh paper retracted hai</p>}
      {unresolved && <p className="audit-note">{PAGE.unresolvedItem}</p>}
      {unresolved && item.candidates.length > 0 && (
        <div className="audit-choose" role="group" aria-label={PAGE.chooseReference}>
          <p className="audit-note">{PAGE.chooseReference}</p>
          {item.candidates.map((c) => (
            <button key={c.key} type="button" className="audit-candidate" disabled={state.busy} onClick={() => onChoose(c.key)}>{c.text}</button>
          ))}
        </div>
      )}
      {r.verdict === "overstated" && r.diff && (
        <dl className="audit-diff">
          <dt>{SENTENCE.paper}</dt>
          <dd>{r.diff.paper}</dd>
          <dt>{SENTENCE.draft}</dt>
          <dd>{r.diff.draft}</dd>
        </dl>
      )}
      {r.sentences.length > 0 && r.verdict !== "cannot_check" && r.verdict !== "nahi_mila" && (
        <blockquote className="audit-sentences" aria-label={SENTENCE.passages}>
          {r.sentences.map((s) => <p key={s.idx}>{s.text}</p>)}
        </blockquote>
      )}
      <p className="audit-meta">
        <span>{evidenceLabel(r)}</span>
        {r.evidence !== "unresolved" && <span>{LICENSE(r.license)}</span>}
        {state.cached && <span>browser se</span>}
      </p>
      {r.paper && !flagging && (
        <button type="button" className="link-btn audit-flag-btn" onClick={() => setFlagging(true)}>{FLAG.button}</button>
      )}
      {flagging && <FlagForm result={r} claim={item.claim} onDone={() => setFlagging(false)} />}
    </li>
  );
}
