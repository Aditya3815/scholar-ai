import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AuditResult } from "@scholar/shared";
import { auditApi, type CombineLine } from "../../lib/audit-api";
import { idbAuditCache } from "../../lib/audit-cache";
import { AuditInputError, AuditStop, checkItem, combinedLine, runAudit, type AuditItem, type AuditPlan } from "../../lib/audit-run";
import { useAuditStatus } from "../../lib/audit-status";
import { buildShareRequest } from "../../lib/audit-share";
import { signIn, useAuth } from "../../lib/auth";
import { AuditShare } from "./AuditShare";
import { AuditSharedPage } from "./AuditSharedPage";
import { AuditVerdictCard, type CardState } from "./AuditVerdictCard";
import { COMBINED, EXAMPLE_PARAGRAPH, EXAMPLE_REFERENCES, PAGE, inputError, stopMessage } from "./copy";
import "../../styles/audit.css";

const DRAFT_KEY = "scholar.audit.draft";
type Draft = { paragraph: string; references: string };
const readDraft = (): Draft => {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") as Partial<Draft> | null;
    return { paragraph: d?.paragraph ?? "", references: d?.references ?? "" };
  } catch {
    return { paragraph: "", references: "" };
  }
};

type Run = {
  plan: AuditPlan | null;
  items: AuditItem[];
  cards: Map<number, CardState>;
  combined: Map<number, CombineLine>;
  progress: { done: number; total: number };
  running: boolean;
  error: string | null;
};
const EMPTY: Run = { plan: null, items: [], cards: new Map(), combined: new Map(), progress: { done: 0, total: 0 }, running: false, error: null };
const blank = (busy = false): CardState => ({ result: null, fullTextAbsentAllowed: false, cached: false, busy });

const SHARED_PATH = /^\/s\/a\/([A-Za-z0-9_-]{43})$/;

/** /citation-audit is the workbench; /s/a/<token> is a shared report, which anybody with the link may read. */
export function AuditPage() {
  const token = SHARED_PATH.exec(location.pathname.replace(/\/+$/, ""))?.[1];
  return token ? <AuditSharedPage token={token} /> : <AuditWorkbench />;
}

function AuditWorkbench() {
  const { user, status: authStatus, providers } = useAuth();
  const { loaded, status } = useAuditStatus();
  const [draft, setDraft] = useState<Draft>(readDraft);
  const [run, setRun] = useState<Run>(EMPTY);
  const ctl = useRef<AbortController | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  const cache = useMemo(() => idbAuditCache(), []);

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* private mode: the draft is simply not remembered */
    }
  }, [draft]);
  useEffect(() => () => ctl.current?.abort(), []);

  const patch = useCallback((fn: (r: Run) => Run) => setRun((r) => fn(r)), []);
  const setCard = (id: number, f: (c: CardState) => CardState) =>
    patch((r) => {
      const cards = new Map(r.cards);
      cards.set(id, f(cards.get(id) ?? blank()));
      return { ...r, cards };
    });

  const start = async () => {
    if (!status) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setRun({ ...EMPTY, running: true });
    try {
      await runAudit(
        draft,
        auditApi,
        cache,
        (id, result) => setCard(id, (cur) => ({ ...cur, result, busy: false })),
        {
          judgeVersion: status.judgeVersion,
          cap: status.cap,
          signal: c.signal,
          onPlan: (plan) =>
            patch((r) => ({ ...r, plan, items: plan.items, cards: new Map(plan.items.map((it) => [it.id, blank()])), progress: { done: 0, total: plan.scheduled } })),
          onProgress: (done, total) => patch((r) => ({ ...r, progress: { done, total } })),
          onInfo: (id, info) => setCard(id, (cur) => ({ ...cur, cached: info.cached, fullTextAbsentAllowed: info.fullTextAbsentAllowed && status.fullTextAbsentAllowed })),
          onCombined: (claimIdx, line) => patch((r) => ({ ...r, combined: new Map(r.combined).set(claimIdx, line) })),
        },
      );
      patch((r) => ({ ...r, running: false }));
    } catch (e) {
      const error = e instanceof AuditInputError ? inputError(e) : e instanceof AuditStop ? stopMessage(e) : "Kuch gadbad hui. Dobara koshish kijiye.";
      patch((r) => ({ ...r, running: false, error }));
    }
  };

  /** One citation on its own: one that waited past the cap, or one whose reference the person has just chosen. */
  const checkOne = async (item: AuditItem) => {
    if (!status || !item.reference) return;
    const c = ctl.current ?? new AbortController();
    setCard(item.id, (cur) => ({ ...cur, busy: true }));
    try {
      const { result, info } = await checkItem(item, auditApi, cache, { judgeVersion: status.judgeVersion, signal: c.signal });
      setCard(item.id, () => ({ result, cached: info.cached, fullTextAbsentAllowed: info.fullTextAbsentAllowed && status.fullTextAbsentAllowed, busy: false }));
      const r = runRef.current;
      const claim = r.plan?.claims[item.claimIdx];
      if (claim && claim.itemIds.length > 1) {
        const parts = claim.itemIds.map((id) => ({ reference: r.items[id]?.reference ?? "", result: id === item.id ? result : (r.cards.get(id)?.result ?? null) }));
        const line = await combinedLine(auditApi, claim.text, parts as { reference: string; result: AuditResult | null }[], c.signal);
        patch((x) => ({ ...x, combined: new Map(x.combined).set(item.claimIdx, line) }));
      }
    } catch (e) {
      setCard(item.id, (cur) => ({ ...cur, busy: false }));
      patch((x) => ({ ...x, error: e instanceof AuditStop ? stopMessage(e) : "Jaanch fail hui. Dobara koshish kijiye." }));
    }
  };
  const choose = (item: AuditItem, key: string) => {
    const cand = item.candidates.find((c) => c.key === key);
    if (!cand) return;
    const chosen: AuditItem = { ...item, refKey: key, reference: cand.text, candidates: [], plan: "run" };
    patch((r) => ({ ...r, items: r.items.map((i) => (i.id === item.id ? chosen : i)) }));
    void checkOne(chosen);
  };

  const stop = () => {
    ctl.current?.abort();
    patch((r) => ({ ...r, running: false }));
  };
  const clear = () => {
    ctl.current?.abort();
    setDraft({ paragraph: "", references: "" });
    setRun(EMPTY);
  };

  const available = authStatus === "ready" && !!user && loaded && !!status;
  const closed = available && !status.gateOpen;
  const canRun = available && !closed && !run.running && draft.paragraph.trim() !== "" && draft.references.trim() !== "";
  const claims = run.plan?.claims ?? [];
  const shareable = run.plan && status ? buildShareRequest(status.judgeVersion, run.plan, run.items, run.cards, run.combined) : null;

  return (
    <div className="audit">
      <section className="vhead" aria-labelledby="audit-h">
        <p className="eyebrow">{PAGE.eyebrow}</p>
        <h1 id="audit-h" className="vtitle">{PAGE.title}</h1>
        <p className="vsub">{PAGE.sub}</p>
      </section>

      {authStatus === "ready" && !user && (
        <div className="card audit-gate" role="status">
          <p>{stopMessage(new AuditStop("signin"))}</p>
          {providers.map((p) => <button key={p.id} type="button" className="btn btn-primary" onClick={() => signIn(p.id)}>{p.label}</button>)}
        </div>
      )}
      {authStatus === "ready" && !!user && loaded && !status && <p className="card audit-gate" role="status">{stopMessage(new AuditStop("off"))}</p>}
      {closed && <p className="card audit-gate" role="status">{PAGE.gateClosed}</p>}

      <form className="card audit-in" onSubmit={(e) => { e.preventDefault(); if (canRun) void start(); }}>
        <label className="vin-label" htmlFor="audit-par">{PAGE.paragraphLabel}</label>
        <p className="vin-hint">{PAGE.paragraphHint}</p>
        <textarea id="audit-par" className="vin-text" value={draft.paragraph} onChange={(e) => setDraft({ ...draft, paragraph: e.target.value })} maxLength={8000} />
        <label className="vin-label" htmlFor="audit-refs">{PAGE.referencesLabel}</label>
        <p className="vin-hint">{PAGE.referencesHint}</p>
        <textarea id="audit-refs" className="vin-text" value={draft.references} onChange={(e) => setDraft({ ...draft, references: e.target.value })} />
        <p className="audit-privacy">{PAGE.privacy}</p>
        <div className="audit-actions">
          <button type="submit" className="btn btn-primary" disabled={!canRun}>{PAGE.run}</button>
          {run.running && <button type="button" className="btn btn-ghost" onClick={stop}>{PAGE.stop}</button>}
          {!run.running && <button type="button" className="btn btn-ghost" onClick={() => setDraft({ paragraph: EXAMPLE_PARAGRAPH, references: EXAMPLE_REFERENCES })}>{PAGE.example}</button>}
          <button type="button" className="btn btn-ghost" onClick={clear}>{PAGE.clear}</button>
        </div>
        {run.running && <p className="audit-progress" role="status">{PAGE.progress(run.progress.done, run.progress.total)}</p>}
        {run.error && <p className="audit-error" role="alert">{run.error}</p>}
      </form>

      {run.plan && run.plan.items.some((i) => i.plan === "over_cap") && <p className="audit-note">{PAGE.overCap(status?.cap ?? 15)}</p>}

      {!run.running && shareable && <AuditShare build={() => shareable} />}

      <div className="audit-results" aria-live="polite">
        {claims.map((c, ci) => (
          <section key={ci} className="card audit-claim">
            <p className="audit-claim-label">{PAGE.claimLabel}</p>
            <p className="audit-claim-text">{c.text}</p>
            <ul className="audit-cards">
              {c.itemIds.map((id) => {
                const item = run.items[id]!;
                return <AuditVerdictCard key={id} item={item} state={run.cards.get(id) ?? blank()} onCheck={() => void checkOne(item)} onChoose={(k) => choose(item, k)} />;
              })}
            </ul>
            {run.combined.get(ci) && <p className="audit-combined" data-line={run.combined.get(ci)}>{COMBINED[run.combined.get(ci)!]}</p>}
          </section>
        ))}
      </div>
    </div>
  );
}
