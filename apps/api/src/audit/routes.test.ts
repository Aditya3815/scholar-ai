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
  const pick = (name: string) => (name === "auditClaims" ? model.complete : name === "auditJudge" ? svc.judge : name === "auditDirection" ? svc.direction : null);
  return { ...real, modelFor: ((d: never, p: { name: string }, s: string, a?: AbortSignal) => (pick(p.name) ? (pick(p.name) as unknown as Complete) : (real.modelFor as (...x: unknown[]) => unknown)(d, p, s, a))) as unknown as typeof real.modelFor };
});

/** What /check reaches outside this file: the reference check (public sources), the shared paper index, and the two models of the judge. Set per test. */
const svc = vi.hoisted(() => ({
  verify: null as null | ((text: string) => Promise<{ result: Record<string, unknown>; cached: boolean }>),
  paper: null as null | ((a: { userId: string; ref: { doi?: string }; key: string }) => Promise<unknown>),
  version: null as null | ((key: string) => Promise<string | null>),
  judge: null as null | ((req: { user: string }) => Promise<{ json: unknown; model: string }>),
  direction: null as null | ((req: { user: string }) => Promise<{ json: unknown; model: string }>),
  verifyCalls: [] as string[],
}));
vi.mock("../references/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("../references/service")>();
  return { ...real, verifyReferenceService: async (_env: unknown, text: string) => (svc.verifyCalls.push(text), svc.verify ? svc.verify(text) : real.verifyReferenceService(_env as never, text)) };
});
vi.mock("../oa/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("../oa/service")>();
  return { ...real, oaService: { ...real.oaService, readPaperForCheck: async (_env: unknown, a: never) => (svc.paper ? svc.paper(a) : real.oaService.readPaperForCheck(_env as never, a)), textVersionOf: async (_env: unknown, key: string) => (svc.version ? svc.version(key) : real.oaService.textVersionOf(_env as never, key)) } };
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
type Opts = { db?: D1Database; method?: string; audit?: string; beta?: string; signedIn?: boolean; ack?: boolean; origin?: string; body?: unknown; raw?: string; path?: string; extraEnv?: Record<string, unknown> };
async function post(o: Opts = {}) {
  const env = {
    DB: o.db ?? (await db({ ack: o.ack })),
    SENTRY_DSN: "https://public@o1.ingest.example/1",
    ENABLE_DEV_ROUTES: "1",
    QA_STUB: "1",
    API_LIMITER: { limit: async () => ({ success: true }) },
    ...(o.audit ? { AUDIT: o.audit } : {}),
    ...(o.beta ? { AUDIT_BETA_USERS: o.beta } : {}),
    ...(o.extraEnv ?? {}),
  };
  const headers: Record<string, string> = { "content-type": "application/json", origin: o.origin ?? ORIGIN, "cf-connecting-ip": "203.0.113.9" };
  if (o.signedIn !== false) headers.cookie = `sid=${TOKEN}`;
  const body = o.raw ?? JSON.stringify(o.body ?? { paragraph: P, markers: [M1] });
  const method = o.method ?? "POST";
  const res = await worker.fetch!(new Request(`${ORIGIN}/api/v1/audit${o.path ?? "/claims"}`, { method, headers, ...(method === "GET" ? {} : { body }) }) as never, env as never, ctx);
  const text = await res.text();
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) as Record<string, unknown>; } catch { return null; } })() };
}

let logged: string[];
let sent: string[];
beforeEach(() => {
  logged = [];
  sent = [];
  model.complete = null;
  svc.verify = svc.paper = svc.judge = svc.direction = svc.version = null;
  svc.verifyCalls = [];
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

// ---- /check ------------------------------------------------------------------------------------------------------------------------------------------------------
import { AUDIT_JUDGE_VERSION } from "./judge";
import { gateKey } from "./gate";

const CLAIM = `${CANARY} dropout lowers overfitting in deep networks`;
const REFERENCE = "Srivastava N. et al. (2014) Dropout. JMLR 15, 1929-1958.";
const GATE_OPEN = { ENABLE_DEV_ROUTES: "1", AUDIT_GATE_BYPASS: "1" };
const verified = async () => ({ result: { status: "verified", match: { doi: "10.1000/x" }, retracted: false }, cached: false });
const abstractPaper = async () => ({ state: "abstract", abstract: "We show that dropout lowers overfitting in deep networks. It is simple to apply.", title: "Dropout", retracted: false });
const judges = (say: unknown = { verdict: "nahi_mila", sentence_idx: [], confidence: 0.9 }) => {
  svc.judge = async () => ({ json: say, model: "m" });
  svc.direction = async () => ({ json: { direction: "same" }, model: "m" });
};
const check = (o: Opts = {}) => post({ audit: "on", path: "/check", extraEnv: GATE_OPEN, body: { claim: CLAIM, reference: REFERENCE }, ...o });

describe("POST /api/v1/audit/check: who may call it, and the gate", () => {
  it("does not exist while AUDIT is off; is closed to a signed-out visitor and to one who has not read the privacy note", async () => {
    expect((await check({ audit: "off" })).status).toBe(404);
    expect((await check({ signedIn: false })).status).toBe(401);
    expect((await check({ ack: false })).json?.type).toBe("privacy_ack_required");
    expect((await check({ audit: "dark", beta: OTHER })).status).toBe(404);
  });
  it("answers 503 audit_gate until the gate has passed for this judge version", async () => {
    const closed = await check({ extraEnv: {} });
    expect([closed.status, closed.json?.type]).toEqual([503, "audit_gate"]);
    const otherVersion = await check({ extraEnv: { CACHE: { get: async (k: string) => (k === gateKey("aj-not-this-one") ? JSON.stringify({ pass: true, hard: { abstract: true, full_text: true } }) : null) } } });
    expect(otherVersion.status).toBe(503);
  });
  it("opens when the KV holds a pass for the running judge version (no development switch)", async () => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    judges();
    const cache = { get: async (k: string) => (k === gateKey(AUDIT_JUDGE_VERSION) ? JSON.stringify({ pass: true, hard: { abstract: true, full_text: true } }) : null) };
    const out = await check({ extraEnv: { CACHE: cache, ENABLE_DEV_ROUTES: "1" } });
    expect([out.status, out.json?.verdict]).toEqual([200, "nahi_mila"]);
  });
  it("the bypass is ignored without development mode", async () => {
    const out = await check({ extraEnv: { AUDIT_GATE_BYPASS: "1", ENABLE_DEV_ROUTES: "0" } });
    expect(out.status).toBe(503);
  });
  it("answers 429 to the 31st citation of a minute for one account", async () => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    judges();
    let n = 0;
    const AUDIT_LIMITER = { limit: async () => ({ success: ++n <= 30 }) };
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await check({ extraEnv: { ...GATE_OPEN, AUDIT_LIMITER } })).status);
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
    expect(statuses[30]).toBe(429);
  });
});

describe("POST /api/v1/audit/check: the body and the answer", () => {
  it("refuses a body it cannot use", async () => {
    for (const body of [{}, { claim: "", reference: REFERENCE }, { claim: 5, reference: REFERENCE }, { claim: CLAIM }, { claim: CLAIM, reference: "  " }, { claim: CLAIM, reference: "r".repeat(5000) }]) {
      expect([(await check({ body })).status, JSON.stringify(body).slice(0, 40)]).toEqual([400, JSON.stringify(body).slice(0, 40)]);
    }
    expect((await check({ body: undefined, raw: "nope" })).status).toBe(400);
  });
  it("refuses a claim over 1,500 characters and a body far over that", async () => {
    expect((await check({ body: { claim: "a ".repeat(800), reference: REFERENCE } })).status).toBe(413);
    expect((await check({ raw: JSON.stringify({ claim: "x".repeat(20_000), reference: REFERENCE }) })).status).toBe(413);
  });
  it("answers a verdict, with the judge version, and says whether the 'whole text' wording may be shown", async () => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    judges();
    const off = await check();
    expect([off.status, off.json?.verdict, off.json?.evidence, off.json?.fullTextAbsentAllowed, off.json?.judgeVersion]).toEqual([200, "nahi_mila", "abstract", false, AUDIT_JUDGE_VERSION]);
    const on = await check({ extraEnv: { ...GATE_OPEN, AUDIT_FULL_TEXT_ABSENT: "on" } });
    expect(on.json?.fullTextAbsentAllowed).toBe(true);
  });
  it("answers { pending } while the paper is being read, and the reference check got the reference only", async () => {
    svc.verify = verified;
    svc.paper = async () => ({ state: "pending" });
    judges();
    const out = await check();
    expect([out.status, out.json?.pending, typeof out.json?.retryAfterMs]).toEqual([200, true, "number"]);
    expect(svc.verifyCalls).toEqual([REFERENCE]);
  });
  it("a reference that is not a verified paper is could-not-check (reference)", async () => {
    svc.verify = async () => ({ result: { status: "mismatch", match: { doi: "10.1000/other" } }, cached: false });
    judges();
    const out = await check();
    expect([out.json?.verdict, out.json?.reason, out.json?.evidence]).toEqual(["cannot_check", "reference", "unresolved"]);
  });
});

describe("POST /api/v1/audit/check: what is kept", () => {
  it("the claim and the reference reach no log line and no outgoing request (the database: check.test.ts)", async () => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    judges({ verdict: "support", sentence_idx: [1000], confidence: 0.95 });
    const env = { ...GATE_OPEN };
    const out = await check({ extraEnv: env });
    expect(out.status).toBe(200);
    expect(logged.filter((l) => l.includes(CANARY) || l.includes("Srivastava"))).toEqual([]);
    expect(sent.filter((x) => x.includes(CANARY) || x.includes("Srivastava"))).toEqual([]);
  });
  it("an unexpected failure answers in fixed words and writes the claim nowhere", async () => {
    svc.verify = verified;
    svc.paper = async () => {
      throw Object.assign(new Error(`failed on ${CLAIM}`), { cause: CLAIM });
    };
    judges();
    const out = await check();
    expect([out.status, out.json?.type]).toEqual([502, "check_failed"]);
    expect(out.text).not.toContain(CANARY);
    expect(logged.filter((l) => l.includes(CANARY))).toEqual([]);
    expect(sent.filter((x) => x.includes(CANARY))).toEqual([]);
  });
});

describe("POST /api/v1/audit/combine", () => {
  const PARTS = [
    { reference: REFERENCE, sentenceIdx: [1000], verdict: "support" },
    { reference: "Ioffe S. (2015) Batch normalization. ICML.", sentenceIdx: [1000], verdict: "support" },
  ];
  const combine = (o: Opts = {}) => post({ audit: "on", path: "/combine", extraEnv: GATE_OPEN, body: { claim: CLAIM, parts: PARTS }, ...o });
  const together = (say: unknown) => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    svc.judge = async () => ({ json: say, model: "m" });
  };
  it("does not exist while AUDIT is off, and is closed to the signed-out and to a closed gate", async () => {
    expect((await combine({ audit: "off" })).status).toBe(404);
    expect((await combine({ signedIn: false })).status).toBe(401);
    expect((await combine({ extraEnv: {} })).json?.type).toBe("audit_gate");
  });
  it("answers the line the reading gives", async () => {
    together({ together: "full", confidence: 0.9 });
    expect((await combine()).json).toEqual({ line: "together_support" });
    together({ together: "partial", confidence: 0.9 });
    expect((await combine()).json).toEqual({ line: "together_not_full" });
  });
  it("refuses a body it cannot use", async () => {
    const one = [PARTS[0]];
    const seven = Array.from({ length: 7 }, () => PARTS[0]);
    const badVerdict = [PARTS[0], { ...PARTS[1], verdict: "maybe" }];
    const badIdx = [PARTS[0], { ...PARTS[1], sentenceIdx: [-1] }];
    const manyIdx = [PARTS[0], { ...PARTS[1], sentenceIdx: [1, 2, 3, 4, 5, 6, 7] }];
    for (const body of [{}, { claim: CLAIM }, { claim: CLAIM, parts: one }, { claim: CLAIM, parts: seven }, { claim: CLAIM, parts: badVerdict }, { claim: CLAIM, parts: badIdx }, { claim: CLAIM, parts: manyIdx }, { claim: "", parts: PARTS }, { claim: CLAIM, parts: "x" }]) {
      expect([(await combine({ body })).status, JSON.stringify(body).slice(0, 50)]).toEqual([400, JSON.stringify(body).slice(0, 50)]);
    }
    expect((await combine({ body: { claim: "a ".repeat(800), parts: PARTS } })).status).toBe(413);
  });
  it("keeps the claim out of the logs and out of every outgoing request when it fails", async () => {
    svc.verify = verified;
    svc.paper = abstractPaper;
    svc.judge = async () => {
      throw new Error(`boom ${CLAIM}`);
    };
    const out = await combine();
    expect(out.json).toEqual({ line: "some_unchecked" });
    svc.paper = async () => {
      throw new Error(CLAIM);
    };
    const bad = await combine();
    expect([bad.status, bad.json?.type]).toEqual([502, "check_failed"]);
    expect(bad.text).not.toContain(CANARY);
    expect(logged.filter((l) => l.includes(CANARY))).toEqual([]);
    expect(sent.filter((x) => x.includes(CANARY))).toEqual([]);
  });
});

describe("GET /api/v1/audit/status", () => {
  const status = (o: Opts = {}) => post({ audit: "on", path: "/status", method: "GET", ...o });
  it("says `on: false` (a 200, so no visitor's console shows an error) while AUDIT is off or for an account not on the list, and needs a sign-in", async () => {
    for (const o of [{ audit: "off" }, { audit: "dark", beta: OTHER }] as Opts[]) {
      const r = await status(o);
      expect([r.status, r.json]).toEqual([200, { on: false }]);
    }
    expect((await status({ signedIn: false })).status).toBe(401);
    // every other route stays a 404 while it is off
    expect((await post({ audit: "off", path: "/shares", method: "GET" })).status).toBe(404);
  });
  it("tells the page its limits, the judge version and whether the gate is open (without the privacy note read)", async () => {
    const closed = await status({ ack: false });
    expect(closed.status).toBe(200);
    expect(closed.json).toMatchObject({ on: true, cap: 15, daily: 30, judgeVersion: AUDIT_JUDGE_VERSION, gateOpen: false, fullTextAbsentAllowed: false });
    const open = await status({ extraEnv: GATE_OPEN });
    expect(open.json?.gateOpen).toBe(true);
  });
});

describe("POST /api/v1/audit/paper", () => {
  const peek = (o: Opts = {}) => post({ audit: "on", path: "/paper", body: { reference: REFERENCE }, ...o });
  it("does not exist while AUDIT is off, and is closed to the signed-out", async () => {
    expect((await peek({ audit: "off" })).status).toBe(404);
    expect((await peek({ signedIn: false })).status).toBe(401);
  });
  it("answers the DOI and the version of the text that is read, and only the reference reaches the public sources", async () => {
    svc.verify = verified;
    svc.version = async () => "hash-1";
    const out = await peek();
    expect([out.status, out.json]).toEqual([200, { doi: "10.1000/x", textVersion: "hash-1" }]);
    expect(svc.verifyCalls).toEqual([REFERENCE]);
  });
  it("answers null for a reference that names no paper, and null while the paper is not read", async () => {
    svc.verify = async () => ({ result: { status: "not_found", match: null }, cached: false });
    expect((await peek()).json).toEqual({ doi: null, textVersion: null });
    svc.verify = verified;
    svc.version = async () => null;
    expect((await peek()).json).toEqual({ doi: "10.1000/x", textVersion: null });
  });
  it("refuses an empty or over-long reference", async () => {
    expect((await peek({ body: { reference: "" } })).status).toBe(400);
    expect((await peek({ body: { reference: "r".repeat(5000) } })).status).toBe(400);
  });
});

describe("POST /api/v1/audit/flag", () => {
  const REPORT = { verdictId: "7f1c2e9a-aaaa-bbbb-cccc-123456789012", doi: "10.1000/x", sentenceIdx: [3, 4], category: "wrong_sentence", verdict: "support", evidence: "full_text", judgeVersion: AUDIT_JUDGE_VERSION };
  const flag = (o: Opts = {}) => post({ audit: "on", path: "/flag", body: REPORT, ...o });
  const rows = async (d: D1Database) => ((await d.prepare("SELECT * FROM audit_flags").all()).results ?? []) as Record<string, unknown>[];
  it("does not exist while AUDIT is off, and is closed to the signed-out", async () => {
    expect((await flag({ audit: "off" })).status).toBe(404);
    expect((await flag({ signedIn: false })).status).toBe(401);
  });
  it("keeps the verdict and its paper, and no text and no account", async () => {
    const d = await db();
    expect((await flag({ db: d })).status).toBe(200);
    const [row] = await rows(d);
    expect(row).toMatchObject({ verdict_id: REPORT.verdictId, doi: "10.1000/x", sentence_idx: "[3,4]", category: "wrong_sentence", verdict: "support", evidence: "full_text", claim: null, note: null });
    expect(Object.keys(row!).sort()).toEqual(["category", "claim", "created_at", "doi", "evidence", "judge_version", "note", "sentence_idx", "verdict", "verdict_id"]);
    expect(JSON.stringify(row)).not.toContain(USER);
  });
  it("keeps the claim and the note only when they are sent, and a second report of a verdict changes it, not adds one", async () => {
    const d = await db();
    await flag({ db: d, body: { ...REPORT, text: { claim: "my claim", note: "the paper says the opposite" } } });
    expect((await rows(d))[0]).toMatchObject({ claim: "my claim", note: "the paper says the opposite" });
    await flag({ db: d, body: { ...REPORT, category: "other" } });
    const after = await rows(d);
    expect(after).toHaveLength(1);
    expect([after[0]!.category, after[0]!.claim]).toEqual(["other", null]);
  });
  it("refuses a report it cannot use", async () => {
    for (const patch of [{ verdictId: "short" }, { doi: "not a doi" }, { category: "rude" }, { verdict: "great" }, { evidence: "vibes" }, { judgeVersion: "v1" }, { sentenceIdx: [-1] }, { sentenceIdx: "3" }, { text: { claim: 5, note: "" } }, { text: { claim: "x".repeat(2000), note: "" } }]) {
      expect([(await flag({ body: { ...REPORT, ...patch } })).status, JSON.stringify(patch)]).toEqual([400, JSON.stringify(patch)]);
    }
  });
});
