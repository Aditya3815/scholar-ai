import { flag, type FlagEnv } from "../platform/switches";
import type { EnvPick } from "../platform/env";

/**
 * The switch of the Citation Audit: the Worker variable `AUDIT` is `off`, `dark` or `on`, and unset is off. Read through the registry's reader (platform/switches.ts), so a value that is not exactly
 * one of them is off and the KV key `flag:AUDIT` can only lower it.
 *
 *   off   nothing of it exists: its routes answer 404.
 *   dark  the accounts named in `AUDIT_BETA_USERS` may use it.
 *   on    everyone may.
 */
export type AuditFlagEnv = FlagEnv & EnvPick<never, "AUDIT" | "AUDIT_BETA_USERS">;

export const auditBetaUsers = (env: AuditFlagEnv | undefined): string[] => (env?.AUDIT_BETA_USERS ?? "").split(/[\s,]+/).filter(Boolean);

/** Is the audit on for anybody (dark or on)? Off, its routes do not exist. */
export async function auditSwitchedOn(env: AuditFlagEnv | undefined): Promise<boolean> {
  const p = (await flag(env ?? {}, "AUDIT")).position;
  return p === "dark" || p === "on";
}

/** May this account use the audit? */
export async function auditOnFor(env: AuditFlagEnv | undefined, userId: string): Promise<boolean> {
  const r = await flag(env ?? {}, "AUDIT");
  return r.position === "on" || (r.position === "dark" && auditBetaUsers(env).includes(userId));
}
