import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_VERSION } from "@scholar/shared";
import { sha256Hex } from "../hash";
import { testD1 } from "../test-d1";
import type { Complete } from "../platform/llm/port";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, RpcTarget: class {} }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class extends Error {} }));

/** The claim finder of these tests: set per test; the route asks for it through modelFor. */
const model = vi.hoisted(() => ({ complete: null as null | ((req: { user: string }) => Promise<{ json: unknown; model: string }>) }));
vi.mock("../platform/llm/profiles", async (importOriginal) => {
  const real = await importOriginal<typeof import("../platform/llm/profiles")>();
  return { ...real, modelFor: ((d: never, p: { name: string }, s: string, a?: AbortSignal) => (p.name === "auditClaims" && model.complete ? (model.complete as unknown as Complete) : (real.modelFor as (...x: unknown[]) => unknown)(d, p, s, a))) as unknown as typeof real.modelFor };
});

const { default: worker } = await import("../index");

const ORIGIN = "http://localhost";
const TOKEN = "s".repeat(40);
const USER = "u-audit";
const OTHER = "u-other";
const CANARY = "CANARY-PARAGRAPH-TEXT";
const P = `${CANARY} dropout reduces error [1]. Training takes twelve hours.`;
const M1 = { start: P.indexOf("[1]"), end: P.indexOf("[1]") + 3 };
const ctx = { waitUntil: (p: Promise<unknown>) => void Promise.resolve(p).catch(() => {}), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;

async function db(opts: { ack?: boolean } = {}): Promise<D1Database> {
  const { db: d, sql } = testD1();
  for (const id of [USER, OTHER]) sql.prepare("INSERT INTO users (id, email, role, privacy_ack) VALUES (?, ?, 'scholar', ?)").run(id, `${id}@example.org`, opts.ack === false ? null : PRIVACY_VERSION);
  sql.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))").run(await sha256Hex(TOKEN), USER);
  return d;
}
type Opts = { audit?: string; beta?: string; signedIn?: boolean; ack?: boolean; origin?: string; body?: unknown; raw?: string };
async function post(o: Opts = {}) {
  const env = {
    DB: await db({ ack: o.ack }),
    SENTRY_DSN: "https://public@o1.ingest.example/1",
    ENABLE_DEV_ROUTES: "1",
    QA_STUB: "1",
    API_LIMITER: { limit: async () => ({ success: true }) },
    ...(o.audit ? { AUDIT: o.audit } : {}),
    ...(o.beta ? { AUDIT_BETA_USERS: o.beta } : {}),
  };
  const headers: Record<string, string> = { "content-type": "application/json", origin: o.origin ?? ORIGIN, "cf-connecting-ip": "203.0.113.9" };
  if (o.signedIn !== false) headers.cookie = `sid=${TOKEN}`;
  const body = o.raw ?? JSON.stringify(o.body ?? { paragraph: P, markers: [M1] });
  const res = await worker.fetch!(new Request(`${ORIGIN}/api/v1/audit/claims`, { method: "POST", headers, body }) as never, env as never, ctx);
  const text = await res.text();
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) as Record<string, unknown>; } catch { return null; } })() };
}

let logged: string[];
let sent: string[];
beforeEach(() => {
  logged = [];
  sent = [];
  model.complete = null;
  for (const k of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));
  vi.stubGlobal("fetch", async (input: unknown, init?: { body?: unknown }) => {
    sent.push(`${String(input)} ${typeof init?.body === "string" ? init.body : ""}`);
    return new Response("{}", { status: 503 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("POST /api/v1/audit/claims: who may call it", () => {
  it("does not exist while AUDIT is off, for anybody", async () => {
    expect((await post({})).status).toBe(404);
    expect((await post({ signedIn: false })).status).toBe(404);
    expect((await post({ audit: "garbage" })).status).toBe(404);
  });
  it("is closed to a signed-out visitor, and to one who has not read the privacy note", async () => {
    const out = await post({ audit: "on", signedIn: false });
    expect([out.status, out.json?.type]).toEqual([401, "unauthorized"]);
    const noAck = await post({ audit: "on", ack: false });
    expect([noAck.status, noAck.json?.type]).toEqual([403, "privacy_ack_required"]);
  });
  it("in dark mode is for the accounts on the list only; a refused account sees a 404", async () => {
    expect((await post({ audit: "dark", beta: OTHER })).status).toBe(404);
    expect((await post({ audit: "dark", beta: `${OTHER}, ${USER}` })).status).toBe(200);
  });
  it("refuses a write from another origin", async () => {
    expect((await post({ audit: "on", origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("POST /api/v1/audit/claims: what it answers", () => {
  it("answers spans of the paragraph and the markers each holds", async () => {
    const out = await post({ audit: "on" });
    expect(out.status).toBe(200);
    const claims = out.json?.claims as { start: number; end: number; markerIdx: number[] }[];
    expect(claims).toHaveLength(1);
    expect(P.slice(claims[0]!.start, claims[0]!.end)).toContain("[1]");
    expect(claims[0]!.markerIdx).toEqual([0]);
  });
  it("refuses a body it cannot use", async () => {
    for (const body of [{}, { paragraph: "  ", markers: [] }, { paragraph: 5, markers: [] }, { paragraph: P }, { paragraph: P, markers: [{ start: 5, end: 5 }] }, { paragraph: P, markers: [{ start: 0, end: 9999 }] }, { paragraph: P, markers: [M1, M1] }, { paragraph: P, markers: [{ start: "a", end: 3 }] }]) {
      expect([(await post({ audit: "on", body })).status, body]).toEqual([400, body]);
    }
    expect((await post({ audit: "on", raw: "not json" })).status).toBe(400);
  });
  it("refuses a paragraph over 8,000 characters, and a body far over that", async () => {
    const long = "a ".repeat(4001);
    expect((await post({ audit: "on", body: { paragraph: long, markers: [] } })).status).toBe(413);
    expect((await post({ audit: "on", raw: JSON.stringify({ paragraph: "x".repeat(70_000), markers: [] }) })).status).toBe(413);
  });
});

describe("POST /api/v1/audit/claims: when the model fails", () => {
  it("answers 502 ai_failed, in fixed words, when the model throws", async () => {
    model.complete = async () => {
      throw new Error(`upstream said: ${P}`);
    };
    const out = await post({ audit: "on" });
    expect([out.status, out.json?.type]).toEqual([502, "ai_failed"]);
    expect(out.text).not.toContain(CANARY);
  });
  it("answers 502 ai_failed when the spans overlap, or the reply is not the schema", async () => {
    model.complete = async () => ({ json: { claims: [{ quote: `${CANARY} dropout reduces error [1].` }, { quote: "error [1]. Training takes" }] }, model: "m" });
    expect((await post({ audit: "on" })).json?.type).toBe("ai_failed");
    model.complete = async () => ({ json: "nonsense", model: "m" });
    expect((await post({ audit: "on" })).status).toBe(502);
  });
  it("never lets the paragraph reach a log line, an error report or any outgoing request", async () => {
    model.complete = async () => {
      throw Object.assign(new Error(`bad: ${P}`), { cause: P });
    };
    await post({ audit: "on" });
    await post({ audit: "on", body: { paragraph: P, markers: "bad" } });
    await post({ audit: "on" }); // a good call too (the stub), for the success path
    model.complete = null;
    await post({ audit: "on" });
    expect(logged.filter((l) => l.includes(CANARY))).toEqual([]);
    expect(sent.filter((s) => s.includes(CANARY))).toEqual([]);
  });
});
