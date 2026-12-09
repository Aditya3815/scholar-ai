import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditResult } from "@scholar/shared";

const fake = vi.hoisted(() => ({ records: new Map<string, unknown>(), writes: [] as string[], failReads: 0 }));
vi.mock("./idb", async () => (await import("../test/fake-idb")).fakeIdb(fake));
const { CACHE_TTL_MS, auditCacheKey, cacheable, claimHash, idbAuditCache } = await import("./audit-cache");

const res = (verdict: AuditResult["verdict"]): AuditResult => ({ verdict, reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, sentences: [], diff: null, n: 1, scored: 1, license: null, retracted: false, judgeVersion: "aj-1", trace: "t", paper: null });

beforeEach(() => {
  fake.records.clear();
  fake.writes.length = 0;
  fake.failReads = 0;
});

describe("the key", () => {
  it("changes with each of the four parts and never holds the claim's words", async () => {
    const base = await auditCacheKey("Thing works.", "10.1000/a", "h1", "aj-1");
    expect(await auditCacheKey("Thing works.", "10.1000/a", "h1", "aj-1")).toBe(base);
    for (const k of [await auditCacheKey("Other works.", "10.1000/a", "h1", "aj-1"), await auditCacheKey("Thing works.", "10.1000/b", "h1", "aj-1"), await auditCacheKey("Thing works.", "10.1000/a", "h2", "aj-1"), await auditCacheKey("Thing works.", "10.1000/a", "h1", "aj-2")]) expect(k).not.toBe(base);
    expect(base).not.toMatch(/Thing|works/);
    expect(await claimHash("x")).toMatch(/^[0-9a-f]{16,}$/);
  });
});

describe("what is kept", () => {
  it("keeps the five verdicts but never 'could not check'", () => {
    expect(["support", "overstated", "ulta", "nahi_mila"].every((v) => cacheable(res(v as AuditResult["verdict"])))).toBe(true);
    expect(cacheable(res("cannot_check"))).toBe(false);
  });
  it("returns what was stored until a week has passed, then forgets it", async () => {
    let now = 5_000;
    const c = idbAuditCache(() => now);
    await c.set("k", { result: res("support"), fullTextAbsentAllowed: true });
    expect((await c.get("k"))?.result.verdict).toBe("support");
    now += CACHE_TTL_MS - 1;
    expect(await c.get("k")).not.toBeNull();
    now += 2;
    expect(await c.get("k")).toBeNull();
  });
  it("answers 'not there' when the browser cannot read, instead of failing", async () => {
    const c = idbAuditCache();
    await c.set("k", { result: res("support"), fullTextAbsentAllowed: false });
    fake.failReads = 5;
    expect(await c.get("k")).toBeNull();
  });
});
