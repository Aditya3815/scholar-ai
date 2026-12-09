import type { AuditLabel } from "./record";

/**
 * The statistics the Citation Audit launch gates are read with (design section 7), kept as pure functions so the harness, the gate job and the tests all read a set of
 * counts the same way. No dependency: the exact (Clopper-Pearson) interval is found by bisection on the binomial tail, in log space.
 */

// Lanczos (g = 7, 9 terms): the log of the gamma function to about 15 digits, which is what the binomial terms below need.
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function lgamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  const x = z - 1;
  let a = LANCZOS[0] as number;
  for (let i = 1; i < 9; i++) a += (LANCZOS[i] as number) / (x + i);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const logChoose = (n: number, k: number) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const pmf = (k: number, n: number, p: number) => Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log1p(-p));

/** P(X >= x) for X ~ Binomial(n, p). */
function tailAtLeast(x: number, n: number, p: number): number {
  let s = 0;
  for (let k = x; k <= n; k++) s += pmf(k, n, p);
  return s;
}
/** P(X <= x) for X ~ Binomial(n, p). */
function tailAtMost(x: number, n: number, p: number): number {
  let s = 0;
  for (let k = 0; k <= x; k++) s += pmf(k, n, p);
  return s;
}

/** The p in (0, 1) where `f(p)` crosses `target`, for an `f` that rises (`increasing`) or falls with p. 60 halvings is about 1e-18. */
function solve(f: (p: number) => number, target: number, increasing: boolean): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The exact two-sided 1 - alpha interval for x events in n tries. A count that cannot exist is an error, not a number. */
export function clopperPearson(x: number, n: number, alpha = 0.05): { lower: number; upper: number } {
  if (!Number.isInteger(n) || n < 1) throw new RangeError("n must be a whole number of at least 1");
  if (!Number.isInteger(x) || x < 0 || x > n) throw new RangeError("x must be a whole number from 0 to n");
  if (!(alpha > 0 && alpha < 1)) throw new RangeError("alpha must be between 0 and 1");
  const lower = x === 0 ? 0 : solve((p) => tailAtLeast(x, n, p), alpha / 2, true);
  const upper = x === n ? 1 : solve((p) => tailAtMost(x, n, p), alpha / 2, false);
  return { lower, upper };
}

export type Evidence = "full_text" | "abstract";

/** The pairs of one evidence kind. `goldUnsupported` = labelled ulta or nahi_mila; `falseSupport` = of those, the ones the audit called support. `support` = labelled support; `falseAlarm` = of those, the ones it called ulta, nahi_mila or overstated (cannot_check is coverage, not an alarm). */
export type Stratum = { goldUnsupported: number; falseSupport: number; support: number; falseAlarm: number };

export type GateCounts = {
  byEvidence: Record<Evidence, Stratum>;
  /** Pairs labelled overstated, and how many of them the audit called support. */
  overstated: number;
  overstatedAsSupport: number;
  /** Claims whose paper was read in full text, and how many of them came back cannot_check. A figure/table abstain is not in `fullTextCannotCheck`: it is counted in `figureTable` and reported apart. */
  fullTextClaims: number;
  fullTextCannotCheck: number;
  figureTable: number;
  /** Pairs with a gold evidence line, and how many of them had it outside the passages the judge was given. */
  recallPairs: number;
  recallMiss: number;
  /** Adversarial pairs the audit called support. Any one is a defect. */
  adversarialFalseSupport: number;
  /** For each label, the share of that class that is synthetic (0 to 1). */
  syntheticShare: Record<AuditLabel, number>;
};

export type GateResult = {
  hard: Record<Evidence, boolean>;
  falseAlarm: Record<Evidence, boolean>;
  soft: boolean;
  coverage: boolean;
  recall: boolean;
  beta: boolean;
  /** The numbers the verdicts rest on, by name, for the report. A rate with nothing to measure is left out. */
  numbers: Record<string, number>;
};

export const HARD_UPPER = 0.05;
export const SOFT_UPPER = 0.1;
export const RECALL_LOWER = 0.95;
export const SYNTHETIC_BETA_ABOVE = 0.3;
/** Integer forms of the point-estimate limits, so a rate exactly at its limit is never lost to floating point: falseAlarm <= 15% of support, cannotCheck <= 25% of claims. */
const FALSE_ALARM_NUM = 3;
const FALSE_ALARM_DEN = 20;

function whole(name: string, v: number): void {
  if (!Number.isInteger(v) || v < 0) throw new RangeError(`${name} must be a whole number, 0 or more`);
}
function within(name: string, part: number, total: number): void {
  if (part > total) throw new RangeError(`${name} cannot be more than its total`);
}
function check(c: GateCounts): void {
  for (const ev of ["full_text", "abstract"] as const) {
    const s = c.byEvidence[ev];
    for (const k of ["goldUnsupported", "falseSupport", "support", "falseAlarm"] as const) whole(`${ev}.${k}`, s[k]);
    within(`${ev}.falseSupport`, s.falseSupport, s.goldUnsupported);
    within(`${ev}.falseAlarm`, s.falseAlarm, s.support);
  }
  for (const k of ["overstated", "overstatedAsSupport", "fullTextClaims", "fullTextCannotCheck", "figureTable", "recallPairs", "recallMiss", "adversarialFalseSupport"] as const) whole(k, c[k]);
  within("overstatedAsSupport", c.overstatedAsSupport, c.overstated);
  within("fullTextCannotCheck + figureTable", c.fullTextCannotCheck + c.figureTable, c.fullTextClaims);
  within("recallMiss", c.recallMiss, c.recallPairs);
  for (const label of Object.keys(c.syntheticShare) as AuditLabel[]) {
    const v = c.syntheticShare[label];
    if (!(v >= 0 && v <= 1)) throw new RangeError("syntheticShare must be between 0 and 1");
  }
}

export function gateResult(c: GateCounts): GateResult {
  check(c);
  const numbers: Record<string, number> = {};
  const hard = {} as Record<Evidence, boolean>;
  const falseAlarm = {} as Record<Evidence, boolean>;
  for (const ev of ["full_text", "abstract"] as const) {
    const s = c.byEvidence[ev];
    if (s.goldUnsupported > 0) {
      const { upper } = clopperPearson(s.falseSupport, s.goldUnsupported);
      numbers[`hard.${ev}.upper`] = upper;
      hard[ev] = upper <= HARD_UPPER;
    } else hard[ev] = false; // nothing to measure is not a pass
    if (s.support > 0) {
      numbers[`falseAlarm.${ev}.rate`] = s.falseAlarm / s.support;
      falseAlarm[ev] = s.falseAlarm * FALSE_ALARM_DEN <= FALSE_ALARM_NUM * s.support;
    } else falseAlarm[ev] = false;
  }

  let soft = false;
  if (c.overstated > 0) {
    const { upper } = clopperPearson(c.overstatedAsSupport, c.overstated);
    numbers["soft.upper"] = upper;
    soft = upper <= SOFT_UPPER;
  }

  let coverage = false;
  if (c.fullTextClaims > 0) {
    numbers["coverage.rate"] = c.fullTextCannotCheck / c.fullTextClaims;
    numbers["figureTable.share"] = c.figureTable / c.fullTextClaims;
    coverage = c.fullTextCannotCheck * 4 <= c.fullTextClaims;
  }

  let recall = false;
  if (c.recallPairs > 0) {
    const { lower } = clopperPearson(c.recallPairs - c.recallMiss, c.recallPairs);
    numbers["recall.lower"] = lower;
    recall = lower >= RECALL_LOWER;
  }

  const beta = Object.values(c.syntheticShare).some((v) => v > SYNTHETIC_BETA_ABOVE);
  return { hard, falseAlarm, soft, coverage, recall, beta, numbers };
}

export const PILOT_GOLD_UNSUPPORTED = 60;
/** Below this many support pairs the false-alarm rate of a pilot is not read. A choice of this code, not of the design: the design says "some support pairs". */
export const PILOT_MIN_SUPPORT = 10;

/**
 * The feasibility pilot (design 7.2). Per 60 gold-unsupported pairs: at most 1 wrong support is a go, 2 means fix the judge, 3 or more is a stop; a longer pilot is read at
 * the same rates. Coverage above 0.35 or false alarms above 0.25 also mean fix the judge, and so does any adversarial pair that got support. `need_60` means the pilot set is
 * not big enough yet to decide (fewer than 60 gold-unsupported pairs, fewer than PILOT_MIN_SUPPORT support pairs, or no full-text claim to read coverage from). The two evidence
 * kinds are counted together here: a pilot gives a direction, not a launch number.
 */
export function pilotDecision(c: GateCounts): "go" | "fix_judge" | "stop" | "need_60" {
  check(c);
  const ft = c.byEvidence.full_text;
  const ab = c.byEvidence.abstract;
  const n = ft.goldUnsupported + ab.goldUnsupported;
  const support = ft.support + ab.support;
  if (n < PILOT_GOLD_UNSUPPORTED || support < PILOT_MIN_SUPPORT || c.fullTextClaims === 0) return "need_60";

  const wrong = ft.falseSupport + ab.falseSupport;
  if (wrong * PILOT_GOLD_UNSUPPORTED >= 3 * n) return "stop";
  if (wrong * PILOT_GOLD_UNSUPPORTED > n) return "fix_judge";

  if (c.fullTextCannotCheck * 100 > c.fullTextClaims * 35) return "fix_judge";
  if ((ft.falseAlarm + ab.falseAlarm) * 100 > support * 25) return "fix_judge";
  if (c.adversarialFalseSupport > 0) return "fix_judge";
  return "go";
}
