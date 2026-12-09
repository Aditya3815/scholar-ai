import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_VERSION } from "@scholar/shared";
import { sha256Hex } from "../hash";
import { testD1 } from "../test-d1";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, RpcTarget: class {} }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class extends Error {} }));
const { default: worker } = await import("../index");
const { eraseAccount } = await import("../account/erase");

const ORIGIN = "http://localhost";
const TOKEN = "s".repeat(40);
const USER = "u-share-r";
const OTHER = "u-share-o";
const OTHER_TOKEN = "o".repeat(40);
const ctx = { waitUntil: (p: Promise<unknown>) => void Promise.resolve(p).catch(() => {}), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;

class Bucket {
  objects = new Map<string, string>();
  put = async (key: string, body: string) => void this.objects.set(key, body);
  get = async (key: string) => (this.objects.has(key) ? { json: async () => JSON.parse(this.objects.get(key)!) } : null);
  delete = async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => this.objects.delete(x));
  list = async (o: { prefix?: string }) => ({ objects: [...this.objects.keys()].filter((k) => k.startsWith(o.prefix ?? "")).map((key) => ({ key })), truncated: false });
}

let t: ReturnType<typeof testD1>;
let files: Bucket;
beforeEach(async () => {
  t = testD1();
  files = new Bucket();
  for (const [id, tok, ack] of [[USER, TOKEN, PRIVACY_VERSION], [OTHER, OTHER_TOKEN, PRIVACY_VERSION]] as const) {
    t.sql.prepare("INSERT INTO users (id, email, role, privacy_ack) VALUES (?, ?, 'scholar', ?)").run(id, `${id}@example.org`, ack);
    t.sql.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))").run(await sha256Hex(tok), id);
  }
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const verdict = { marker: "[1]", verdict: "support", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, n: 8, retracted: false, doi: "10.1000/a", sentences: ["The effect was clear."], diff: null, fullTextAbsentAllowed: false };
const REPORT = { judgeVersion: "aj-0123456789abcdef", claims: [{ text: "CANARY-DRAFT dropout helps [1].", combined: null, verdicts: [verdict] }] };

async function call(path: string, o: { method?: string; body?: unknown; who?: string | null; audit?: string; limiter?: boolean } = {}) {
  const env = { DB: t.db, FILES: files, ENABLE_DEV_ROUTES: "1", API_LIMITER: { limit: async () => ({ success: true }) }, ...(o.audit === "off" ? {} : { AUDIT: o.audit ?? "on" }), ...(o.limiter === false ? { AUDIT_LIMITER: { limit: async () => ({ success: false }) } } : {}) };
  const headers: Record<string, string> = { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": "203.0.113.9" };
  if (o.who !== null) headers.cookie = `sid=${o.who ?? TOKEN}`;
  const method = o.method ?? "GET";
  const res = await worker.fetch!(new Request(`${ORIGIN}/api/v1/audit${path}`, { method, headers, ...(method === "GET" || method === "DELETE" ? {} : { body: JSON.stringify(o.body ?? REPORT) }) }) as never, env as never, ctx);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: (() => { try { return JSON.parse(text) as Record<string, any>; } catch { return null; } })() };
}
const share = async (who?: string) => (await call("/share", { method: "POST", ...(who ? { who } : {}) })).json as { id: string; token: string; expiresAt: string };

describe("POST /api/v1/audit/share", () => {
  it("does not exist while the audit is off; is closed to a signed-out visitor", async () => {
    expect((await call("/share", { method: "POST", audit: "off" })).status).toBe(404);
    expect((await call("/share", { method: "POST", who: null })).status).toBe(401);
    expect(files.objects.size).toBe(0);
  });
  it("makes a link: the token once, the object in audit-share/, and 201", async () => {
    const r = await call("/share", { method: "POST" });
    expect(r.status).toBe(201);
    expect(r.json!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...files.objects.keys()]).toEqual([`audit-share/${r.json!.id}.json`]);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("refuses a report that does not fit, a body that is too big, and a flood", async () => {
    expect((await call("/share", { method: "POST", body: { judgeVersion: "x", claims: [] } })).json!.type).toBe("invalid_request");
    expect((await call("/share", { method: "POST", body: { ...REPORT, pad: "x".repeat(130 * 1024) } })).status).toBe(413);
    expect((await call("/share", { method: "POST", limiter: false })).status).toBe(429);
    expect(files.objects.size).toBe(0);
  });
  it("answers 429 share_limit at the 21st link", async () => {
    for (let i = 0; i < 20; i++) expect((await call("/share", { method: "POST" })).status).toBe(201);
    const r = await call("/share", { method: "POST" });
    expect([r.status, r.json!.type]).toEqual([429, "share_limit"]);
  });
});

describe("GET /api/v1/audit/shared/:token: the page's one read", () => {
  it("sends exactly the headers a link that is its own key needs", async () => {
    const { token } = await share();
    const r = await call(`/shared/${token}`, { who: null });
    expect(r.status).toBe(200);
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.json!.report.claims[0].text).toContain("CANARY-DRAFT");
  });
  it("needs no sign-in, and the same errors carry the same headers", async () => {
    const wrong = await call(`/shared/${"w".repeat(43)}`, { who: null });
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(wrong.headers.get("referrer-policy")).toBe("no-referrer");
    expect(wrong.headers.get("cache-control")).toBe("private, no-store");
  });
  it("is 410 after 30 days, and then nothing", async () => {
    const { token } = await share();
    t.sql.prepare("UPDATE audit_shares SET expires_at = datetime('now', '-1 minute')").run();
    const gone = await call(`/shared/${token}`, { who: null });
    expect([gone.status, gone.json!.type]).toEqual([410, "expired"]);
    expect(files.objects.size).toBe(0);
    expect((await call(`/shared/${token}`, { who: null })).status).toBe(404);
  });
  it("is 404 for anybody while the audit is off", async () => {
    const { token } = await share();
    expect((await call(`/shared/${token}`, { who: null, audit: "off" })).status).toBe(404);
  });
  it("the request log has the path without the token", async () => {
    const lines: string[] = [];
    (console.log as unknown as ReturnType<typeof vi.fn>).mockImplementation((l: string) => void lines.push(String(l)));
    const { token } = await share();
    await call(`/shared/${token}`, { who: null });
    expect(lines.join("\n")).not.toContain(token);
    expect(lines.join("\n")).toContain("/api/v1/audit/shared/:token");
  });
});

describe("ending a link", () => {
  it("deletes the object and the row; the link then fails; another account cannot", async () => {
    const { id, token } = await share();
    expect((await call(`/share/${id}`, { method: "DELETE", who: OTHER_TOKEN })).status).toBe(404);
    expect(files.objects.size).toBe(1);
    expect((await call(`/share/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(files.objects.size).toBe(0);
    expect((await call(`/shared/${token}`, { who: null })).status).toBe(404);
    expect((await call("/share/not-an-id", { method: "DELETE" })).status).toBe(404);
  });
  it("GET /shares lists the account's own open links only", async () => {
    await share();
    await share(OTHER_TOKEN);
    const mine = await call("/shares");
    expect(mine.json!.shares).toHaveLength(1);
    expect(JSON.stringify(mine.json)).not.toMatch(/token|CANARY/);
  });
});

describe("erasing the account", () => {
  it("removes every shared report of it from R2, and leaves another account's", async () => {
    await share();
    await share();
    const other = await share(OTHER_TOKEN);
    expect(files.objects.size).toBe(3);
    await eraseAccount({ DB: t.db, FILES: files, PUBLIC_BASE_URL: ORIGIN } as never, USER, { tombstone: false });
    expect([...files.objects.keys()]).toEqual([`audit-share/${other.id}.json`]);
    expect(t.sql.prepare("SELECT COUNT(*) AS n FROM audit_shares WHERE user_id = ?").get(USER)).toEqual({ n: 0 });
  });
});

describe("a draft's words are kept nowhere but the shared report", () => {
  it("a run of the page's other calls leaves audit-share/ empty", async () => {
    await call("/status");
    await call("/shares");
    await call("/flag", { method: "POST", body: { verdictId: "abcdefgh-1", doi: "10.1000/a", sentenceIdx: [1], category: "other", verdict: "support", evidence: "full_text", judgeVersion: "aj-0123456789abcdef" } });
    expect(files.objects.size).toBe(0);
  });
});
