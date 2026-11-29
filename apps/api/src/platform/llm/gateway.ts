import { PolicyError, QuotaError, assertAllowed, selectChain } from "./policy";
import { sha256Hex } from "../../hash";
import { costCents } from "./pricing";
import type {
  Attempt,
  Ledger,
  LlmProvider,
  LlmRequest,
  LlmResult,
  ModelRef,
  ResponseCache,
  Sensitivity,
  StreamHooks,
  TaskKind,
} from "./types";

export type GatewayConfig = {
  routes: Record<TaskKind, Record<Sensitivity, ModelRef[]>>;
  /** Tokens (in + out) a subject may use per UTC day, across all tasks. */
  dailyTokenQuota: number;
  perCallTimeoutMs: number;
  /** Responses to PUBLIC requests are cached; private requests are never cached. */
  publicCacheTtlSeconds: number;
  maxPromptChars: number;
};

export type GatewayDeps = {
  providers: Record<string, LlmProvider>;
  ledger: Ledger;
  cache?: ResponseCache;
  config: GatewayConfig;
};

/**
 * A model that its provider has retired (Workers AI: HTTP 410, code 5028, "was deprecated on ...") fails the same way for every request, so it is not asked again for a while: the next model is asked at
 * once and the log says so once, by name (Qwen3 30B was retired on 20 Nov 2026 and cost every message one failed call before anyone saw it). The memory is the isolate's own; a new isolate asks once more.
 */
const RETIRED_FOR_MS = 30 * 60_000;
const retired = new Map<string, number>();
export const looksRetired = (message: string): boolean => /\b5028\b|\bdeprecated\b|\bretired\b|\b410\b|model .*(not found|no longer)/i.test(message);
export const retiredModels = (now = Date.now()): string[] => [...retired].filter(([, at]) => now - at < RETIRED_FOR_MS).map(([m]) => m);
export const forgetRetired = (): void => retired.clear();

export class AllProvidersFailedError extends Error {
  constructor(public attempts: Attempt[]) {
    super(`all providers failed: ${attempts.map((a) => `${a.provider}/${a.model}: ${a.error}`).join(" | ")}`);
    this.name = "AllProvidersFailedError";
  }
}

/** Models sometimes wrap JSON in prose or markdown; take the outermost {...} or [...]. */
export function extractJson(text: string): unknown {
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((i) => i >= 0);
  if (starts.length === 0) throw new Error("no JSON in output");
  const s = Math.min(...starts);
  const e = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (e <= s) throw new Error("unterminated JSON");
  return JSON.parse(text.slice(s, e + 1));
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createGateway(deps: GatewayDeps) {
  const { providers, ledger, cache, config } = deps;

  /** Shared by `complete` (no hooks) and `stream` (hooks): same quota, routing, privacy checks and ledger either way. */
  async function run(req: LlmRequest, hooks?: StreamHooks, abort?: AbortSignal): Promise<LlmResult> {
    if (!req.system.trim() || !req.user.trim()) throw new Error("system and user prompts are required");
    if (req.system.length + req.user.length > config.maxPromptChars) {
      throw new Error(`prompt too long (max ${config.maxPromptChars} characters)`);
    }

    // 1. Quota (cheap D1 read) before spending any provider budget.
    const used = await ledger.tokensToday(req.subject);
    if (used >= config.dailyTokenQuota) {
      throw new QuotaError(`daily AI quota reached (${used}/${config.dailyTokenQuota} tokens); resets 00:00 UTC`);
    }

    // 2. Route. Throws NoRouteError if no provider is allowed for this sensitivity (never silently downgrades).
    const chain = selectChain(config.routes[req.task][req.sensitivity], req.sensitivity, providers);

    // 3. Public-only response cache.
    let cacheKey: string | null = null;
    if (cache && req.sensitivity === "public") {
      cacheKey = `llm:${await sha256Hex(JSON.stringify([req.task, req.system, req.user, req.schema ?? null]))}`;
      const hit = await cache.get(cacheKey);
      if (hit) {
        const cachedResult = { ...(JSON.parse(hit) as LlmResult), cached: true, attempts: [] };
        hooks?.onContent?.(cachedResult.text);
        return cachedResult;
      }
    }

    // 4. Fallback chain.
    const attempts: Attempt[] = [];
    const live = chain.filter(({ ref }) => !((retired.get(`${ref.provider}/${ref.model}`) ?? 0) > Date.now() - RETIRED_FOR_MS));
    for (const { ref, provider } of live.length > 0 ? live : chain) {
      assertAllowed(provider, req.sensitivity); // defence in depth: re-checked immediately before the call
      const t0 = Date.now();
      // Once any text has reached the caller we cannot quietly switch to another provider (the reader already saw a partial answer).
      let started = false;
      const wrapped: StreamHooks | undefined = hooks && {
        onThinking: hooks.onThinking,
        onContent: (d) => {
          started = true;
          hooks.onContent?.(d);
        },
      };
      try {
        const providerReq = { system: req.system, user: req.user, schema: req.schema, maxTokens: req.maxTokens };
        const timeout = AbortSignal.timeout(req.timeoutMs ?? config.perCallTimeoutMs);
        const signal = abort ? AbortSignal.any([timeout, abort]) : timeout;
        let r: Awaited<ReturnType<LlmProvider["complete"]>>;
        if (wrapped && provider.stream) r = await provider.stream(ref.model, providerReq, signal, wrapped);
        else {
          r = await provider.complete(ref.model, providerReq, signal);
          wrapped?.onContent?.(r.text);
        }
        let json: unknown;
        if (req.schema) json = extractJson(r.text); // invalid JSON counts as a failed attempt -> next provider
        const ms = Date.now() - t0;
        attempts.push({ provider: ref.provider, model: ref.model, ok: true, ms });

        const tokensIn = r.tokensIn ?? Math.ceil((req.system.length + req.user.length) / 4);
        const tokensOut = r.tokensOut ?? Math.ceil(r.text.length / 4);
        await ledger
          .record({
            subject: req.subject,
            task: req.task,
            sensitivity: req.sensitivity,
            provider: ref.provider,
            model: ref.model,
            tokensIn,
            tokensOut,
            costCents: costCents(ref.model, tokensIn, tokensOut, r.tokensCached ?? 0).cents,
            ok: true,
            ms,
            label: req.label ?? null,
            tokensCached: r.tokensCached ?? 0,
          })
          .catch((e) => console.warn("ledger write failed", e));

        const result: LlmResult = {
          text: r.text,
          json,
          provider: ref.provider,
          model: ref.model,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
          ms,
          cached: false,
          attempts,
        };
        if (cache && cacheKey) {
          await cache.set(cacheKey, JSON.stringify(result), config.publicCacheTtlSeconds).catch(() => {});
        }
        return result;
      } catch (e) {
        if (e instanceof PolicyError) throw e; // never swallow a policy violation by moving on
        attempts.push({ provider: ref.provider, model: ref.model, ok: false, ms: Date.now() - t0, error: errMsg(e) });
        if (looksRetired(errMsg(e)) && !retired.has(`${ref.provider}/${ref.model}`)) {
          retired.set(`${ref.provider}/${ref.model}`, Date.now());
          console.error(JSON.stringify({ level: "error", msg: "llm_model_retired", provider: ref.provider, model: ref.model, task: req.task }));
        }
        if (started) break; // partial output was already delivered: report the failure instead of starting over elsewhere
      }
    }

    const last = attempts[attempts.length - 1]!;
    await ledger
      .record({
        subject: req.subject, task: req.task, sensitivity: req.sensitivity,
        provider: last.provider, model: last.model, tokensIn: 0, tokensOut: 0, costCents: 0, ok: false, ms: last.ms, label: req.label ?? null,
      })
      .catch(() => {});
    throw new AllProvidersFailedError(attempts);
  }

  return { complete: (req: LlmRequest) => run(req), stream: (req: LlmRequest, hooks: StreamHooks, abort?: AbortSignal) => run(req, hooks, abort) };
}

