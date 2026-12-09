import { devMode } from "../platform/dev";
import type { Env } from "../platform/env";

/**
 * The accuracy gate of the Citation Audit (design 7; plan Task 3.4). The gate job (run by the owner, Task 3.10) writes the result of the measured gates for ONE judge version to KV:
 *
 *   audit_gate:<judge version>  ->  { "pass": true, "hard": { "abstract": true, "full_text": true }, "at": "2026-12-20T10:00:00Z" }
 *
 * `/check` answers 503 `audit_gate` unless that key holds a passing result for the judge version that is running: a changed prompt, model or threshold is a new version with no result, so it
 * stays shut until it has been measured again. `hard.<kind>` is the hard gate (gold-unsupported called support, upper bound <= 5%) of that kind of evidence; where it did not pass, a
 * "support" or "overstated" on that kind of evidence is shown as "could not check" (weak evidence). Anything missing, unreadable or not exactly as written here is a closed gate.
 */

export type GateEnv = Partial<Pick<Env, "CACHE" | "ENABLE_DEV_ROUTES" | "AUDIT_GATE_BYPASS">>;
export type GateState = { open: true; hard: { abstract: boolean; full_text: boolean } } | { open: false };

export const gateKey = (judgeVersion: string) => `audit_gate:${judgeVersion}`;

const CLOSED: GateState = { open: false };

export async function readGate(env: GateEnv, judgeVersion: string): Promise<GateState> {
  // A development or test run may open it by hand. Development mode does not exist in production (push-secrets never pushes ENABLE_DEV_ROUTES or this variable).
  if (devMode(env) && env.AUDIT_GATE_BYPASS === "1") return { open: true, hard: { abstract: true, full_text: true } };
  if (!env.CACHE) return CLOSED;
  let raw: string | null;
  try {
    raw = await env.CACHE.get(gateKey(judgeVersion));
  } catch {
    return CLOSED;
  }
  if (!raw) return CLOSED;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return CLOSED;
  }
  if (!v || typeof v !== "object") return CLOSED;
  const o = v as { pass?: unknown; hard?: { abstract?: unknown; full_text?: unknown } };
  if (o.pass !== true) return CLOSED;
  return { open: true, hard: { abstract: o.hard?.abstract === true, full_text: o.hard?.full_text === true } };
}
