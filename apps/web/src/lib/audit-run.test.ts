import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditResult } from "@scholar/shared";
import { ApiError } from "./api/client";
import type { AuditApi, CheckReply, CombinePart } from "./audit-api";

const fake = vi.hoisted(() => ({ records: new Map<string, unknown>(), writes: [] as string[], failReads: 0 }));
vi.mock("./idb", async () => (await import("../test/fake-idb")).fakeIdb(fake));

const { AuditInputError, AuditStop, POLL_BUDGET_MS, combinedLine, planItems, readInput, runAudit } = await import("./audit-run");
const { auditCacheKey, idbAuditCache } = await import("./audit-cache");

const JV = "aj-0000000000000001";
const sentenceSpans = (paragraph: string, markers: { start: number; end: number }[]) => {
  const spans: { start: number; end: number; markerIdx: number[] }[] = [];
  let from = 0;
  for (const m of paragraph.matchAll(/[^.]*?\.(?:\s|$)/g)) {
    const start = m.index!;
    const end = start + m[0].trimEnd().length;
    const idx = markers.flatMap((mk, i) => (mk.start >= start && mk.end <= end ? [i] : []));
    if (idx.length) spans.push({ start: from === 0 ? start : start, end, markerIdx: idx });
    from = end;
  }
  return spans;
};
const refs = (n: number) => Array.from({ length: n }, (_, i) => `[${i + 1}] Author${i + 1}, A. (2020). Title number ${i + 1} about things. Journal of Things, 1, 1-9.`).join("\n");
const para = (n: number) => Array.from({ length: n }, (_, i) => `Thing ${i + 1} works [${i + 1}].`).join(" ");

const result = (over: Partial<AuditResult> = {}): AuditResult => ({
  verdict: "nahi_mila", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, sentences: [], diff: null, n: 8, scored: 100, license: "CC-BY-4.0", retracted: false, judgeVersion: JV, trace: "t",
  paper: { doi: "10.1000/x", textVersion: "h1" }, ...over,
});

type Script = { check?: (claim: string, reference: string, call: number) => Promise<CheckReply> | CheckReply; peek?: (reference: string) => { doi: string | null; textVersion: string | null }; combine?: (claim: string, parts: CombinePart[]) => { line: "together_support" | "together_not_full" | "some_unchecked" } };
function makeApi(s: Script = {}) {
  const calls = { check: 0, paper: 0, combine: 0, claims: 0, inFlight: 0, maxInFlight: 0, checked: [] as string[], combineParts: [] as CombinePart[][] };
  const api: AuditApi = {
    claims: async (p, markers) => (calls.claims++, sentenceSpans(p, markers)),
    paper: async (r) => (calls.paper++, s.peek ? s.peek(r) : { doi: `10.1000/${/Author(\d+)/.exec(r)?.[1] ?? "x"}`, textVersion: "h1" }),
    check: async (claim, reference) => {
      calls.check++;
      calls.checked.push(claim);
      calls.inFlight++;
      calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
      try {
        await new Promise((r) => setTimeout(r, 1));
        const doi = `10.1000/${/Author(\d+)/.exec(reference)?.[1] ?? "x"}`;
        return s.check ? await s.check(claim, reference, calls.check) : { ...result({ paper: { doi, textVersion: "h1" } }), fullTextAbsentAllowed: false };
      } finally {
        calls.inFlight--;
      }
    },
    combine: async (claim, parts) => (calls.combine++, calls.combineParts.push(parts), s.combine ? s.combine(claim, parts) : { line: "together_support" }),
  };
  return { api, calls };
}

function harness(api: AuditApi, n = 3, over: { judgeVersion?: string; cap?: number; cache?: ReturnType<typeof idbAuditCache>; paragraph?: string; references?: string; signal?: AbortSignal } = {}) {
  const got = new Map<number, AuditResult>();
  const sleeps: number[] = [];
  const events: string[] = [];
  const combined = new Map<number, string>();
  const cache = over.cache ?? idbAuditCache();
  const done = runAudit(
    { paragraph: over.paragraph ?? para(n), references: over.references ?? refs(n) },
    api,
    cache,
    (i, r) => (got.set(i, r), events.push(`r${i}`)),
    {
      judgeVersion: over.judgeVersion ?? JV,
      ...(over.cap ? { cap: over.cap } : {}),
      ...(over.signal ? { signal: over.signal } : {}),
      sleep: async (ms) => void sleeps.push(ms),
      onCombined: (c, line) => combined.set(c, line),
    },
  );
  return { done, got, sleeps, events, combined, cache };
}

beforeEach(() => {
  fake.records.clear();
  fake.writes.length = 0;
  fake.failReads = 0;
});

describe("reading the input", () => {
  it("refuses an input it cannot start from, before anything is asked", async () => {
    const { api, calls } = makeApi();
    for (const [input, why] of [
      [{ paragraph: "", references: refs(2) }, "empty"],
      [{ paragraph: para(2), references: "  " }, "empty"],
      [{ paragraph: "No marker here at all.", references: refs(2) }, "no_markers"],
      [{ paragraph: "x ".repeat(5000), references: refs(2) }, "too_long"],
    ] as const) {
      await expect(runAudit(input, api, idbAuditCache(), () => {}, { judgeVersion: JV })).rejects.toMatchObject({ name: "AuditInputError", why });
    }
    expect(calls.claims).toBe(0);
    expect(() => readInput({ paragraph: para(61), references: refs(61) })).toThrow(AuditInputError);
  });
});

describe("checking", () => {
  it("shows every verdict once, only when it is final, and asks each citation's claim exactly as written", async () => {
    const { api, calls } = makeApi();
    const h = harness(api, 3);
    await h.done;
    expect([...h.got.keys()].sort()).toEqual([0, 1, 2]);
    expect(h.events).toHaveLength(3);
    expect(calls.checked.sort()).toEqual(["Thing 1 works [1].", "Thing 2 works [2].", "Thing 3 works [3]."]);
  });

  it("asks again about a paper still being read after 2 s, 4 s, then every 8 s, and gives up after 60 s", async () => {
    const { api, calls } = makeApi({ check: () => ({ pending: true, retryAfterMs: 4000 }) });
    const h = harness(api, 1);
    await h.done;
    expect(h.sleeps.slice(0, 4)).toEqual([2000, 4000, 8000, 8000]);
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(POLL_BUDGET_MS);
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThan(POLL_BUDGET_MS - 8000);
    expect(calls.check).toBe(h.sleeps.length + 1);
    const r = h.got.get(0)!;
    expect([r.verdict, r.reason]).toEqual(["cannot_check", "pending_too_long"]);
    expect(h.events).toHaveLength(1);
  });

  it("shows the verdict once the paper is read, and never the 'still reading' answer", async () => {
    const { api } = makeApi({ check: (_c, _r, call) => (call < 3 ? { pending: true, retryAfterMs: 1 } : { ...result(), fullTextAbsentAllowed: false }) });
    const h = harness(api, 1);
    await h.done;
    expect(h.got.get(0)!.verdict).toBe("nahi_mila");
    expect(h.sleeps).toEqual([2000, 4000]);
    expect(h.events).toHaveLength(1);
  });

  it("never has more than three checks in flight", async () => {
    const { api, calls } = makeApi();
    const h = harness(api, 12, { cap: 20 });
    await h.done;
    expect(calls.check).toBe(12);
    expect(calls.maxInFlight).toBe(3);
    expect(h.got.size).toBe(12);
  });

  it("checks the first AUDIT_CAP citations and leaves the rest to be chosen", async () => {
    const { api, calls } = makeApi();
    let plan: ReturnType<typeof planItems> | null = null;
    const got = new Set<number>();
    await runAudit({ paragraph: para(18), references: refs(18) }, api, idbAuditCache(), (i) => got.add(i), { judgeVersion: JV, sleep: async () => {}, onPlan: (p) => (plan = p) });
    expect(plan!.scheduled).toBe(15);
    expect(plan!.items.filter((i) => i.plan === "over_cap")).toHaveLength(3);
    expect(calls.check).toBe(15);
    expect(got.size).toBe(15);
  });

  it("makes no verdict for a marker that fits no reference, or several: could not check (reference), nothing asked", async () => {
    const { api, calls } = makeApi();
    const h = harness(api, 0, { paragraph: "Thing works [7]. Other thing works [1].", references: refs(2) });
    await h.done;
    const r = [...h.got.values()].map((x) => [x.verdict, x.reason]);
    expect(r).toContainEqual(["cannot_check", "reference"]);
    expect(calls.check).toBe(1);
  });
});

describe("the browser's cache", () => {
  it("a verdict found in it asks no model: the claim is not sent again", async () => {
    const { api, calls } = makeApi();
    const first = harness(api, 3);
    await first.done;
    expect(calls.check).toBe(3);
    const again = harness(api, 3, { cache: first.cache });
    await again.done;
    expect(calls.check).toBe(3);
    expect(again.got.size).toBe(3);
    expect([...again.got.values()].every((r) => r.verdict === "nahi_mila")).toBe(true);
  });
  it("a new judge version is a miss", async () => {
    const { api, calls } = makeApi();
    await harness(api, 2).done;
    const other = harness(api, 2, { judgeVersion: "aj-0000000000000002" });
    await other.done;
    expect(calls.check).toBe(4);
  });
  it("a paper whose text has changed is a miss", async () => {
    let version = "h1";
    const { api, calls } = makeApi({ peek: (r) => ({ doi: `10.1000/${/Author(\d+)/.exec(r)![1]}`, textVersion: version }) });
    await harness(api, 2).done;
    version = "h2";
    await harness(api, 2).done;
    expect(calls.check).toBe(4);
  });
  it("stores a verdict under the paper and text version it was made from, whatever the peek said", async () => {
    const { api } = makeApi({ peek: () => ({ doi: "10.1000/1", textVersion: null }), check: () => ({ ...result({ paper: { doi: "10.1000/1", textVersion: "h9" } }), fullTextAbsentAllowed: true }) });
    await harness(api, 1).done;
    const key = await auditCacheKey("Thing 1 works [1].", "10.1000/1", "h9", JV);
    expect(fake.records.has(`audit/${key}`)).toBe(true);
  });
  it("keeps no 'could not check', and keeps the draft's words out of its keys", async () => {
    const { api } = makeApi({ check: () => ({ ...result({ verdict: "cannot_check", reason: "allowance" }), fullTextAbsentAllowed: false }) });
    await harness(api, 2).done;
    expect([...fake.records.keys()].filter((k) => k.startsWith("audit/"))).toEqual([]);
    const { api: api2 } = makeApi();
    await harness(api2, 2).done;
    for (const k of fake.records.keys()) expect(k).not.toMatch(/Thing/);
  });
  it("an entry older than a week is not used", async () => {
    let now = 1_000_000;
    const cache = idbAuditCache(() => now);
    const { api, calls } = makeApi();
    await harness(api, 1, { cache }).done;
    now += 8 * 24 * 3600_000;
    await harness(api, 1, { cache }).done;
    expect(calls.check).toBe(2);
  });
  it("a browser that will not read it still audits", async () => {
    const { api, calls } = makeApi();
    await harness(api, 2).done;
    fake.failReads = 100;
    await harness(api, 2).done;
    expect(calls.check).toBe(4);
  });
});

describe("a claim that cites several papers", () => {
  const two = { paragraph: "Both help [1, 2].", references: refs(2) };
  const support = (n: number) => ({ ...result({ verdict: "support", sentences: [{ idx: n, text: "x" }], paper: { doi: `10.1000/${n}`, textVersion: "h1" } }), fullTextAbsentAllowed: false });
  it("asks once, with the sentences each check chose", async () => {
    const { api, calls } = makeApi({ check: (_c, r) => support(Number(/Author(\d+)/.exec(r)![1])), combine: () => ({ line: "together_support" }) });
    const h = harness(api, 0, two);
    await h.done;
    expect(calls.combine).toBe(1);
    expect(calls.combineParts[0]!.map((p) => [p.sentenceIdx, p.verdict])).toEqual([[[1], "support"], [[2], "support"]]);
    expect(h.combined.get(0)).toBe("together_support");
  });
  it("is 'some unchecked' without asking when a part could not be checked", async () => {
    const { api, calls } = makeApi({ check: (_c, r) => (/Author1/.test(r) ? support(1) : { ...result({ verdict: "cannot_check", reason: "weak_evidence" }), fullTextAbsentAllowed: false }) });
    const h = harness(api, 0, two);
    await h.done;
    expect([h.combined.get(0), calls.combine]).toEqual(["some_unchecked", 0]);
  });
  it("is 'not full' without asking when a part found nothing", async () => {
    const { api, calls } = makeApi({ check: (_c, r) => (/Author1/.test(r) ? support(1) : { ...result(), fullTextAbsentAllowed: false }) });
    const h = harness(api, 0, two);
    await h.done;
    expect([h.combined.get(0), calls.combine]).toEqual(["together_not_full", 0]);
  });
  it("is 'some unchecked' when the server cannot say", async () => {
    const { api } = makeApi({ check: (_c, r) => support(Number(/Author(\d+)/.exec(r)![1])), combine: () => { throw new Error("down"); } });
    const h = harness(api, 0, two);
    await h.done;
    expect(h.combined.get(0)).toBe("some_unchecked");
  });
  it("is 'some unchecked' when one of the citations was left over the cap", async () => {
    const { api, calls } = makeApi({ check: (_c, r) => support(Number(/Author(\d+)/.exec(r)![1])) });
    const h = harness(api, 0, { ...two, cap: 1 });
    await h.done;
    expect([h.combined.get(0), calls.combine]).toEqual(["some_unchecked", 0]);
  });
  it("combinedLine, on its own: the same rules", async () => {
    const { api } = makeApi();
    const ok = result({ verdict: "support", sentences: [{ idx: 1, text: "x" }] });
    expect(await combinedLine(api, "c", [{ reference: "a", result: ok }, { reference: "b", result: null }])).toBe("some_unchecked");
    expect(await combinedLine(api, "c", [{ reference: "a", result: ok }, { reference: "b", result: result({ verdict: "ulta", sentences: [{ idx: 1, text: "x" }] }) }])).toBe("together_not_full");
    expect(await combinedLine(api, "c", [{ reference: "a", result: ok }, { reference: "b", result: result({ verdict: "support", sentences: [] }) }])).toBe("some_unchecked");
  });
});

describe("when the server refuses or fails", () => {
  const err = (status: number, type: string) => new ApiError(status, type as never, "t");
  it("stops the whole run when signed out, when the privacy note is not read, when the gate is shut or the audit is off", async () => {
    for (const [status, type, why] of [[401, "unauthorized", "signin"], [403, "privacy_ack_required", "ack"], [503, "audit_gate", "gate"], [404, "not_found", "off"]] as const) {
      const { api, calls } = makeApi({ check: () => { throw err(status, type); } });
      const h = harness(api, 8, { cap: 8 });
      await expect(h.done).rejects.toMatchObject({ name: "AuditStop", why });
      expect(calls.check).toBeLessThanOrEqual(3);
    }
  });
  it("a check that fails is 'could not check (check failed)' for that citation only", async () => {
    const { api } = makeApi({ check: (c) => { if (/Thing 2/.test(c)) throw err(502, "check_failed"); return { ...result(), fullTextAbsentAllowed: false }; } });
    const h = harness(api, 3);
    await h.done;
    expect([h.got.get(1)!.verdict, h.got.get(1)!.reason]).toEqual(["cannot_check", "check_failed"]);
    expect(h.got.get(0)!.verdict).toBe("nahi_mila");
  });
  it("waits and asks again after a rate-limit answer, at most twice", async () => {
    let n = 0;
    const { api, calls } = makeApi({ check: () => { n++; throw new ApiError(429, "rate_limited", "t", undefined, {}, "5"); } });
    const h = harness(api, 1);
    await h.done;
    expect(calls.check).toBe(3);
    expect(h.sleeps).toEqual([5000, 5000]);
    expect(h.got.get(0)!.reason).toBe("check_failed");
    expect(n).toBe(3);
  });
  it("the claim sentences failing is a stop, not a verdict", async () => {
    const { api } = makeApi();
    api.claims = async () => { throw new ApiError(502, "ai_failed", "t"); };
    await expect(harness(api, 2).done).rejects.toMatchObject({ name: "AuditStop", why: "claims_failed" });
  });
  it("an abandoned run stops asking", async () => {
    const ctl = new AbortController();
    const { api, calls } = makeApi({ check: async () => { ctl.abort(); return { ...result(), fullTextAbsentAllowed: false }; } });
    const h = harness(api, 12, { cap: 12, signal: ctl.signal });
    await h.done;
    expect(calls.check).toBeLessThanOrEqual(3);
  });
});

describe("AuditStop is a real class", () => {
  it("carries why", () => {
    expect(new AuditStop("gate").why).toBe("gate");
  });
});
