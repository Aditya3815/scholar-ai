import { beforeEach, describe, expect, it, vi } from "vitest";
import { SHARE_MAX_ACTIVE, type SharedReport, type SharedVerdict } from "@scholar/shared";
import { testD1 } from "../test-d1";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, RpcTarget: class {} }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class extends Error {} }));
const { SHARE_PREFIX, createShare, deleteShare, deleteSharesOf, listShares, purgeExpiredShares, readShare, readShareRequest, withLicences } = await import("./share");

class Bucket {
  objects = new Map<string, string>();
  puts = 0;
  put = async (key: string, body: string) => (this.puts++, void this.objects.set(key, body));
  get = async (key: string) => (this.objects.has(key) ? { json: async () => JSON.parse(this.objects.get(key)!) } : null);
  delete = async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => this.objects.delete(x));
}

const U1 = "u-share-1";
const U2 = "u-share-2";
const sent = (n: number) => Array.from({ length: 12 }, (_, i) => `w${n}${i}`).join(" ") + ".";
const verdict = (over: Record<string, unknown> = {}) => ({
  marker: "[1]", verdict: "support", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, n: 8, retracted: false, doi: "10.1000/open", sentences: [sent(1), sent(2), sent(3)], diff: null, fullTextAbsentAllowed: false, ...over,
});
const body = (over: Record<string, unknown> = {}) => ({ judgeVersion: "aj-0123456789abcdef", claims: [{ text: "My draft sentence about dropout [1].", combined: null, verdicts: [verdict()] }], ...over });
const request = (over: Record<string, unknown> = {}) => readShareRequest(body(over))!;

let sql: ReturnType<typeof testD1>["sql"];
let env: { DB: D1Database; FILES: Bucket & R2Bucket };
beforeEach(() => {
  const t = testD1();
  sql = t.sql;
  for (const id of [U1, U2]) sql.prepare("INSERT INTO users (id, email, role) VALUES (?, ?, 'scholar')").run(id, `${id}@example.org`);
  for (const [key, license] of [["doi:10.1000/open", "cc-by"], ["doi:10.1000/nc", "cc-by-nc"]] as const) sql.prepare("INSERT INTO oa_papers (key, doi, license, status) VALUES (?, ?, ?, 'ready')").run(key, key.slice(4), license);
  sql.prepare("INSERT INTO oa_papers (key, doi, license, status) VALUES ('doi:10.1000/queued', '10.1000/queued', 'cc-by', 'queued')").run();
  env = { DB: t.db, FILES: new Bucket() as never };
});

describe("what the page may send", () => {
  it("a good request is read, field by field", () => {
    const r = readShareRequest(body())!;
    expect(r.claims[0]!.verdicts[0]).toMatchObject({ marker: "[1]", verdict: "support", doi: "10.1000/open", license: null });
  });
  it("nothing outside the shape is kept, and the licence it names is not believed", () => {
    const r = readShareRequest(body({ claims: [{ text: "t", combined: null, evil: "x", verdicts: [verdict({ license: "CC0", extra: "x" })] }] }))!;
    expect(JSON.stringify(r)).not.toMatch(/"evil"|"extra"|CC0/);
    expect(r.claims[0]!.verdicts[0]!.license).toBeNull();
  });
  it("refuses what does not fit", () => {
    const bad: [string, unknown][] = [
      ["no judge version", body({ judgeVersion: "x" })],
      ["no claims", body({ claims: [] })],
      ["61 claims", body({ claims: Array.from({ length: 61 }, () => ({ text: "t", combined: null, verdicts: [verdict()] })) })],
      ["16 verdicts", body({ claims: [{ text: "t", combined: null, verdicts: Array.from({ length: 16 }, () => verdict()) }] })],
      ["unknown verdict", body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ verdict: "great" })] }] })],
      ["unknown evidence", body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ evidence: "rumour" })] }] })],
      ["6 sentences", body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ sentences: [1, 2, 3, 4, 5, 6].map(sent) })] }] })],
      ["a sentence that is not text", body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ sentences: [5] })] }] })],
      ["a NUL in the text", body({ claims: [{ text: "a\u0000b", combined: null, verdicts: [verdict()] }] })],
      ["a claim past 1500 chars", body({ claims: [{ text: "x".repeat(1501), combined: null, verdicts: [verdict()] }] })],
      ["a doi that is none", body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ doi: "not a doi" })] }] })],
      ["a combined line that is none", body({ claims: [{ text: "t", combined: "yes", verdicts: [verdict()] }] })],
      ["a string as body", "x"],
      ["null", null],
    ];
    for (const [why, b] of bad) expect(readShareRequest(b), why).toBeNull();
  });
});

describe("licences come from the index", () => {
  it("a CC BY paper in the index is open, a CC BY-NC one is not, one the index does not hold or has not read has none", async () => {
    const claims = readShareRequest(body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ doi: "10.1000/open" }), verdict({ doi: "10.1000/nc" }), verdict({ doi: "10.1000/unknown" }), verdict({ doi: "10.1000/queued" }), verdict({ doi: null, evidence: "unresolved", sentences: [] })] }] }))!.claims;
    const out = (await withLicences(env, claims))[0]!.verdicts.map((v) => v.license);
    expect(out).toEqual(["cc-by", "cc-by-nc", null, null, null]);
  });
});

describe("creating a share", () => {
  it("writes the capped report to R2 under audit-share/, and only the token's hash to D1", async () => {
    const made = await createShare(env, U1, request(), () => new Date("2026-12-09T10:00:00Z"));
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const keys = [...env.FILES.objects.keys()];
    expect(keys).toEqual([`${SHARE_PREFIX}${made.id}.json`]);
    const stored = JSON.parse(env.FILES.objects.get(keys[0]!)!) as SharedReport;
    expect(stored.createdAt).toBe("2026-12-09T10:00:00.000Z");
    expect(stored.claims[0]!.text).toBe("My draft sentence about dropout [1].");
    // cc-by in the index: 2 sentences, not the 3 sent
    expect(stored.claims[0]!.verdicts[0]!.sentences).toEqual([sent(1), sent(2)]);
    expect(stored.claims[0]!.verdicts[0]!.license).toBe("cc-by");
    // D1 holds the hash and nothing that opens the report
    const rows = JSON.stringify(sql.prepare("SELECT * FROM audit_shares").all());
    expect(rows).not.toContain(made.token);
    expect(rows).not.toContain("My draft");
    expect(rows).toMatch(/[0-9a-f]{64}/);
  });
  it("a paper that is not open to reuse shows one sentence of at most 40 words, with its DOI; the licence the page claimed does not help", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `t${i}`).join(" ") + ".";
    const made = await createShare(env, U1, readShareRequest(body({ claims: [{ text: "t", combined: null, verdicts: [verdict({ doi: "10.1000/nc", sentences: [long, sent(2)], license: "CC0" })] }] }))!);
    expect(made.ok).toBe(true);
    const stored = JSON.parse([...env.FILES.objects.values()][0]!) as SharedReport;
    const v = stored.claims[0]!.verdicts[0] as SharedVerdict;
    expect(v.sentences).toHaveLength(1);
    expect(v.sentences[0]!.replace(/…$/, "").split(" ")).toHaveLength(40);
    expect(v.doi).toBe("10.1000/nc");
    expect(v.license).toBe("cc-by-nc");
  });
  it("350 words from one paper are at most 300 in the stored report", async () => {
    const big = (tag: string) => Array.from({ length: 90 }, (_, i) => `${tag}${i}`).join(" ") + ".";
    const verdicts = [1, 2, 3, 4].map((n) => verdict({ sentences: [big(`a${n}`), big(`b${n}`)] }));
    await createShare(env, U1, readShareRequest(body({ claims: [{ text: "t", combined: null, verdicts }] }))!);
    const stored = JSON.parse([...env.FILES.objects.values()][0]!) as SharedReport;
    const n = stored.claims[0]!.verdicts.flatMap((v) => v.sentences).join(" ").replace(/…/g, "").split(/\s+/).filter(Boolean).length;
    expect(n).toBeLessThanOrEqual(300);
  });
  it("the link expires in 30 days", async () => {
    const made = await createShare(env, U1, request());
    if (!made.ok) throw new Error("not made");
    const days = (Date.parse(made.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });
  it("is refused at the 21st open link, and ended links make room", async () => {
    const ids: string[] = [];
    for (let i = 0; i < SHARE_MAX_ACTIVE; i++) {
      const m = await createShare(env, U1, request());
      if (m.ok) ids.push(m.id);
    }
    expect(ids).toHaveLength(SHARE_MAX_ACTIVE);
    const before = env.FILES.objects.size;
    expect(await createShare(env, U1, request())).toEqual({ ok: false, why: "limit" });
    expect(env.FILES.objects.size).toBe(before);
    expect((await createShare(env, U2, request())).ok).toBe(true);
    await deleteShare(env, U1, ids[0]!);
    expect((await createShare(env, U1, request())).ok).toBe(true);
  });
  it("leaves no object behind when the row cannot be written", async () => {
    const broken = { ...env, DB: new Proxy(env.DB, { get: (t, k) => (k === "prepare" ? (q: string) => (/INSERT INTO audit_shares/.test(q) ? { bind: () => ({ run: async () => { throw new Error("D1 down"); } }) } : t.prepare(q)) : (t as never)[k]) }) };
    await expect(createShare(broken as never, U1, request())).rejects.toThrow("D1 down");
    expect(env.FILES.objects.size).toBe(0);
  });
});

describe("reading and ending a share", () => {
  const make = async (user = U1) => {
    const m = await createShare(env, user, request());
    if (!m.ok) throw new Error("not made");
    return m;
  };
  it("the token opens the report; a wrong token and a malformed one are 'missing'", async () => {
    const m = await make();
    const got = await readShare(env, m.token);
    expect(got.state).toBe("ok");
    if (got.state === "ok") expect(got.report.claims[0]!.text).toContain("dropout");
    expect((await readShare(env, "x".repeat(43))).state).toBe("missing");
    expect((await readShare(env, "short")).state).toBe("missing");
    expect((await readShare(env, m.id)).state).toBe("missing");
  });
  it("after 30 days it is 'expired', and the object goes at once", async () => {
    const m = await make();
    sql.prepare("UPDATE audit_shares SET expires_at = datetime('now', '-1 minute')").run();
    expect((await readShare(env, m.token)).state).toBe("expired");
    expect(env.FILES.objects.size).toBe(0);
    expect((await readShare(env, m.token)).state).toBe("missing");
  });
  it("an object that has gone is 'missing'", async () => {
    const m = await make();
    env.FILES.objects.clear();
    expect((await readShare(env, m.token)).state).toBe("missing");
  });
  it("ending a link removes the object and the row; it is only the owner's to end", async () => {
    const m = await make();
    expect(await deleteShare(env, U2, m.id)).toBe(false);
    expect(env.FILES.objects.size).toBe(1);
    expect(await deleteShare(env, U1, m.id)).toBe(true);
    expect(env.FILES.objects.size).toBe(0);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM audit_shares").get()).toEqual({ n: 0 });
    expect((await readShare(env, m.token)).state).toBe("missing");
    expect(await deleteShare(env, U1, m.id)).toBe(false);
  });
  it("the list is the person's own open links", async () => {
    await make(U1);
    await make(U1);
    await make(U2);
    sql.prepare("UPDATE audit_shares SET expires_at = datetime('now', '-1 minute') WHERE rowid = 1").run();
    expect(await listShares(env.DB, U1)).toHaveLength(1);
    expect(await listShares(env.DB, U2)).toHaveLength(1);
  });
  it("erasing an account's shares leaves another account's alone", async () => {
    for (let i = 0; i < 3; i++) await make(U1);
    const other = await make(U2);
    expect(await deleteSharesOf(env, U1)).toBe(3);
    expect([...env.FILES.objects.keys()]).toEqual([`${SHARE_PREFIX}${other.id}.json`]);
  });
  it("the night's purge takes reports a week past expiry, and not the ones that only just expired", async () => {
    const a = await make();
    const b = await make();
    sql.prepare("UPDATE audit_shares SET expires_at = datetime('now', '-8 days') WHERE id = ?").run(a.id);
    sql.prepare("UPDATE audit_shares SET expires_at = datetime('now', '-1 day') WHERE id = ?").run(b.id);
    expect(await purgeExpiredShares(env)).toBe(1);
    expect([...env.FILES.objects.keys()]).toEqual([`${SHARE_PREFIX}${b.id}.json`]);
  });
});

describe("without a share, nothing is kept", () => {
  it("a refused request writes no object and no row", () => {
    expect(readShareRequest({ judgeVersion: "bad", claims: [] })).toBeNull();
    expect(env.FILES.puts).toBe(0);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM audit_shares").get()).toEqual({ n: 0 });
  });
});
