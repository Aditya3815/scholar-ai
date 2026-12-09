import { AUDIT_DAILY } from "@scholar/shared";
/**
 * What a person may check in a day, and what a day may cost everybody (design 5.5, plan Task 3.3). Counts only: no text, no citation, no verdict is ever written here.
 *
 *   reserveCitation  takes one citation of the person's day before any work is done (atomic: two requests at once cannot both take the last one)
 *   refundCitation   gives it back when the check ended before any model was asked (outcomeRefunds says when)
 *   chargeSpend      adds what a model call cost, estimated from tokens, to the day's total (an aborted or failed call is charged too: the provider still counted it)
 *   underCeiling     whether the day still has room; the checks stop, with the ordinary "limit reached" answer, when it has none
 */

/** Citations one account may check in a day (the value is shared with the page: packages/shared/src/audit.ts). */
export const AUDIT_DAILY_MAX = AUDIT_DAILY;
/** The day's ceiling for everybody together, in US dollars, when AUDIT_DAILY_USD is not set to a number. */
export const AUDIT_DAILY_USD_DEFAULT = 5;

export async function reserveCitation(db: D1Database, userId: string, day: string, max: number): Promise<boolean> {
  if (!(max >= 1)) return false;
  // The first citation of a day inserts (n = 1) and the ON CONFLICT branch only counts up while n < max, so "max" is a hard limit whatever the order of the requests.
  const r = await db.prepare("INSERT INTO audit_daily (user_id, day, n) VALUES (?1, ?2, 1) ON CONFLICT (user_id, day) DO UPDATE SET n = n + 1 WHERE n < ?3").bind(userId, day, max).run();
  return (r.meta?.changes ?? 0) === 1;
}

export const refundCitation = (db: D1Database, userId: string, day: string) =>
  db.prepare("UPDATE audit_daily SET n = MAX(0, n - 1) WHERE user_id = ?1 AND day = ?2").bind(userId, day).run();

/** Estimated cost in millionths of a dollar of a call that used `tokens` (prompt and answer together). A price too high on purpose: it makes the ceiling come early, never late. */
export const MICRO_USD_PER_TOKEN = 1;
export function estimateMicroUsd(tokens: number): number {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  return Math.max(1, Math.ceil(tokens * MICRO_USD_PER_TOKEN));
}

export async function chargeSpend(db: D1Database, day: string, microUsd: number): Promise<void> {
  const amount = Number.isFinite(microUsd) ? Math.max(0, Math.round(microUsd)) : 0;
  if (amount === 0) return;
  await db.prepare("INSERT INTO audit_spend (day, micro_usd) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET micro_usd = micro_usd + ?2").bind(day, amount).run();
}

/**
 * True while the day's spend is under the cap. The cap is checked before a check starts and the spend added after, so checks that run at the same moment can pass the line together: the overshoot
 * is at most the cost of the checks in flight (a few cents), which is why the ceiling is a safety stop and not the price list.
 */
export async function underCeiling(db: D1Database, day: string, usdCap: number): Promise<boolean> {
  if (!(usdCap > 0)) return false;
  const row = await db.prepare("SELECT micro_usd FROM audit_spend WHERE day = ?1").bind(day).first<{ micro_usd: number }>();
  return (row?.micro_usd ?? 0) < Math.round(usdCap * 1_000_000);
}

/** The ceiling in dollars from AUDIT_DAILY_USD: a positive number, else the default (a typo must not open the ceiling or close the feature, so it is the default, not 0 and not infinity). */
export function dailyCeilingUsd(env: { AUDIT_DAILY_USD?: string }): number {
  const raw = env.AUDIT_DAILY_USD?.trim();
  if (!raw || !/^\d+(\.\d+)?$/.test(raw)) return AUDIT_DAILY_USD_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : AUDIT_DAILY_USD_DEFAULT;
}

/** How a check ended. The allowance depends on it: a check that never asked a model costs nothing and is refunded; one that did is not, whatever came back. */
export type CheckOutcome =
  | "judged" // a verdict from the judge (any verdict)
  | "judge_failed" // the judge or the direction call started and failed
  | "judge_timeout" // started and ran out of time
  | "aborted" // started and the browser went away
  | "quota" // a model call was refused for the AI allowance: nothing was spent, but it was started
  | "pending" // the paper is still being read
  | "reference_unresolved" // the reference could not be matched to a paper
  | "ceiling" // the day's ceiling was reached
  | "gate" // the accuracy gate is not passed (503)
  | "abstained_before_model"; // a rule answered "cannot check" before any model (figure rule, nothing to read)

const REFUNDS: Record<CheckOutcome, boolean> = {
  judged: false,
  judge_failed: false,
  judge_timeout: false,
  aborted: false,
  quota: false,
  pending: true,
  reference_unresolved: true,
  ceiling: true,
  gate: true,
  abstained_before_model: true,
};
export const outcomeRefunds = (outcome: CheckOutcome): boolean => REFUNDS[outcome];
