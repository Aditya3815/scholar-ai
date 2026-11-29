import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, m } from "motion/react";
import { GitCompareArrows, Telescope, TriangleAlert, X } from "lucide-react";
import { useId } from "react";
import { textAttrs } from "@scholar/shared";
import { ASPECT_LABEL, MAX_COMPARE, MAX_PICK, MIN_COMPARE, clearPicks, closeCompare, runCompare, runGaps, useCompare, type GapResult } from "../lib/compare";
import { easeOut, spring } from "../lib/motion";

/** The bar that shows what is chosen to compare, and the sheet with the table. Every cell is a sentence of the paper's own abstract; an empty cell says the abstract does not state it. */
export function CompareSheet() {
  const { picked, open, mode, status, result, gapResult, error } = useCompare();
  const id = useId();
  const reason = mode === "gaps" ? gapResult?.reason : result?.reason;
  return (
    <>
      {picked.length > 0 && !open && (
        <div className="cmp-bar" role="region" aria-label="Compare papers">
          <span>{picked.length} of {MAX_PICK} chosen{picked.length < MIN_COMPARE ? ": choose at least one more" : ""}</span>
          <button type="button" className="btn btn-primary btn-sm" disabled={picked.length < MIN_COMPARE || picked.length > MAX_COMPARE} title={picked.length > MAX_COMPARE ? `Compare takes up to ${MAX_COMPARE} papers` : undefined} onClick={() => void runCompare()}>
            <GitCompareArrows size={15} aria-hidden="true" />
            <span>Compare</span>
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={picked.length < MIN_COMPARE} onClick={() => void runGaps()}>
            <Telescope size={15} aria-hidden="true" />
            <span>Find gaps</span>
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearPicks}>Clear</button>
        </div>
      )}
      <Dialog.Root open={open} onOpenChange={(o) => !o && closeCompare()}>
        <AnimatePresence>
          {open && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild forceMount>
                <m.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: easeOut }} />
              </Dialog.Overlay>
              <Dialog.Content asChild forceMount aria-describedby={`${id}-d`}>
                <m.aside className="drawer pv-sheet cmp-sheet" initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%", transition: { duration: 0.2 } }} transition={spring}>
                  <header className="pv-head">
                    <Dialog.Title className="pv-kicker">{mode === "gaps" ? "Gaps in these papers" : "Compare papers"}</Dialog.Title>
                    <div className="pv-nav">
                      <Dialog.Close className="icon-btn" aria-label="Close">
                        <X size={18} aria-hidden="true" />
                      </Dialog.Close>
                    </div>
                  </header>
                  <div className="pv-scroll">
                    <p id={`${id}-d`} className="cmp-note">
                      {mode === "gaps"
                        ? "Built only from the abstracts of the papers you chose. The sentences are the papers' own words. A suggestion is not a finding: it can only say what was not found in these abstracts, never that nobody has done it."
                        : "Built only from the abstracts. Each cell is a sentence of the paper's own abstract; “Not stated in the abstract” means the abstract is silent, not that the paper lacks it."}
                    </p>
                    {status === "working" && <p role="status" className="oa-stage">Reading the abstracts…</p>}
                    {status === "error" && <p className="retract" role="alert">{error}</p>}
                    {status === "done" && reason && (
                      <p className="oa-basis" data-kind="abstract" role="note">
                        <TriangleAlert size={15} aria-hidden="true" />
                        <span>
                          {reason === "no_abstract" ? "At least two of these papers need an abstract to be compared." : reason === "quota" ? "You have used today's AI allowance." : "The comparison could not be made just now. Please try again."}
                        </span>
                      </p>
                    )}
                    {status === "done" && mode === "gaps" && gapResult && !reason && <Gaps r={gapResult} />}
                    {status === "done" && mode === "compare" && result && !reason && (
                      <div className="cmp-scroll">
                        <table className="cmp-table">
                          <thead>
                            <tr>
                              <th scope="col"><span className="sr-only">Aspect</span></th>
                              {result.papers.map((p) => (
                                <th scope="col" key={p.n} {...textAttrs(p.title)}>{p.title}{p.year ? ` (${p.year})` : ""}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {result.aspects.map((a) => (
                              <tr key={a}>
                                <th scope="row">{ASPECT_LABEL[a] ?? a}</th>
                                {result.papers.map((p) => {
                                  const cell = p.cells[a] ?? [];
                                  return (
                                    <td key={p.n}>
                                      {!p.read ? <span className="cmp-none">No abstract to read</span> : cell.length === 0 ? <span className="cmp-none">Not stated in the abstract</span> : cell.map((s, i) => <p key={i}>{s}</p>)}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </m.aside>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
    </>
  );
}

/** The suggestions first, each with the sentences it rests on (and any that point the other way); then every paper's own sentences about what is open. */
function Gaps({ r }: { r: GapResult }) {
  const title = (n: number) => r.papers.find((p) => p.n === n)?.title ?? `Paper ${n}`;
  return (
    <div className="gap-view">
      <section aria-labelledby="gap-h">
        <h3 id="gap-h">Suggestions to check</h3>
        {r.hypotheses.length === 0 ? (
          <p className="cmp-none">Nothing in these abstracts supports a suggestion.</p>
        ) : (
          <ol className="gap-list">
            {r.hypotheses.map((h, i) => (
              <li key={i}>
                <p className="gap-text">{h.text}</p>
                <p className="gap-label">Rests on</p>
                <ul>{h.support.map((x, k) => <li key={k}><q>{x.sentence}</q> <span className="cmp-none">{title(x.n)}</span></li>)}</ul>
                {h.against.length > 0 && (
                  <>
                    <p className="gap-label">Points the other way</p>
                    <ul>{h.against.map((x, k) => <li key={k}><q>{x.sentence}</q> <span className="cmp-none">{title(x.n)}</span></li>)}</ul>
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      <section aria-labelledby="gap-p">
        <h3 id="gap-p">What each abstract says is open</h3>
        {r.papers.map((p) => {
          const g = r.gaps.find((x) => x.n === p.n);
          return (
            <div key={p.n} className="gap-paper">
              <h4 {...textAttrs(p.title)}>{p.title}{p.year ? ` (${p.year})` : ""}</h4>
              {!p.read ? <p className="cmp-none">No abstract to read</p> : !g ? <p className="cmp-none">Not found in this abstract</p> : g.sentences.map((s, i) => <p key={i}>{s}</p>)}
            </div>
          );
        })}
      </section>
    </div>
  );
}
