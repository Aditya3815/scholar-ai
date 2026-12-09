import { describe, expect, it } from "vitest";
import type { AuditResult } from "@scholar/shared";
import type { PaperForCheck } from "../oa/service";
import type { StreamComplete } from "../platform/llm/port";
import { testD1 } from "../test-d1";
import { checkCitation, type CheckDeps, type Pending } from "./check";
import { chargeSpend } from "./allowance";

const DAY = "2026-12-09";
const CANARY = "SODHSETU-CANARY-claim-xyz";
const CLAIM = `${CANARY} dropout lowers overfitting in deep networks`;
const REF = { ref: { doi: "10.1000/x" }, retracted: false };
const v = (xs: number[]) => new Float32Array(xs);
const chunk = (idx: number, text: string, e: number[] | null) => ({ idx, page: 1 + Math.floor(idx / 3), text, embedding: e ? v(e) : null });
const CHUNKS = [chunk(0, "We study training of deep networks.", [1, 0, 0]), chunk(1, "Dropout lowers overfitting in deep networks on every benchmark we tried.", [0, 1, 0]), chunk(2, "Training takes a long time on one machine.", [0, 0, 1])];
const longText = "x ".repeat(400); // makes the text long enough for its pages
const READY = (over: Partial<Extract<PaperForCheck, { state: "ready" }>> = {}): PaperForCheck => ({ state: "ready", chunks: CHUNKS.map((c, i) => (i === 2 ? { ...c, text: `${c.text} ${longText}` } : c)), pages: 1, license: "CC-BY-4.0", title: "Dropout", retracted: false, textVersion: "h1", ...over });
const ABSTRACT = (text = "We show that dropout lowers overfitting in deep networks. It is simple to apply."): PaperForCheck => ({ state: "abstract", abstract: text, title: "Dropout", retracted: false });

type Say = { verdict: string; idx?: number[]; confidence?: number; diff?: { paper: string; draft: string } };
function models(say: Say | (() => never) = { verdict: "nahi_mila" }, direction: "same" | "opposite" = "same") {
  const calls = { judge: 0, direction: 0, embed: 0, requests: [] as string[] };
  const judge: StreamComplete = async (req) => {
    calls.judge++;
    calls.requests.push(req.user);
    if (typeof say === "function") say();
    const s = say as Say;
    return { json: { verdict: s.verdict, sentence_idx: s.idx ?? [], confidence: s.confidence ?? 0.9, ...(s.diff ? { diff: s.diff } : {}) }, model: "m" };
  };
  const dir: StreamComplete = async () => {
    calls.direction++;
    return { json: { direction: direction }, model: "m" };
  };
  const embed = async (t: string[]) => {
    calls.embed++;
    return t.map(() => [0, 1, 0]);
  };
  return { calls, judge, direction: dir, embed };
}
const open = { open: true as const, hard: { abstract: true, full_text: true } };

function setup(o: { paper?: PaperForCheck; resolve?: CheckDeps["resolveReference"]; say?: Say | (() => never); direction?: "same" | "opposite"; gate?: CheckDeps["gate"]; embed?: "off" | "fails"; maxPerDay?: number; ceilingUsd?: number; signal?: AbortSignal } = {}) {
  const t = testD1();
  const m = models(o.say, o.direction);
  const deps: CheckDeps = {
    db: t.db,
    userId: "u1",
    day: DAY,
    resolveReference: o.resolve ?? (async () => REF),
    readPaper: async () => o.paper ?? READY(),
    embed: o.embed === "off" ? null : o.embed === "fails" ? async () => { m.calls.embed++; throw new Error("down"); } : m.embed,
    judge: m.judge,
    direction: m.direction,
    gate: o.gate ?? open,
    ceilingUsd: o.ceilingUsd ?? 5,
    ...(o.maxPerDay ? { maxPerDay: o.maxPerDay } : {}),
    ...(o.signal ? { signal: o.signal } : {}),
  };
  const run = (claim = CLAIM) => checkCitation(deps, { claim, reference: "Srivastava 2014 Dropout" });
  const used = async () => (await t.db.prepare("SELECT n FROM audit_daily WHERE user_id = 'u1' AND day = ?").bind(DAY).first<{ n: number }>())?.n ?? 0;
  const spend = async () => (await t.db.prepare("SELECT micro_usd FROM audit_spend WHERE day = ?").bind(DAY).first<{ micro_usd: number }>())?.micro_usd ?? 0;
  return { run, used, spend, calls: m.calls, t, deps };
}
const asResult = (r: AuditResult | Pending) => {
  expect("pending" in r).toBe(false);
  return r as AuditResult;
};

describe("the reference and the paper", () => {
  it("a reference that names no paper is could-not-check (reference), with no model and no allowance", async () => {
    const s = setup({ resolve: async () => null });
    const r = asResult(await s.run());
    expect([r.verdict, r.reason, r.evidence]).toEqual(["cannot_check", "reference", "unresolved"]);
    expect([s.calls.judge, s.calls.embed, await s.used()]).toEqual([0, 0, 0]);
  });
  it("a paper still being read is pending, and takes no allowance", async () => {
    const s = setup({ paper: { state: "pending" } });
    const r = await s.run();
    expect(r).toMatchObject({ pending: true });
    expect((r as Pending).retryAfterMs).toBeGreaterThan(0);
    expect([s.calls.judge, s.calls.embed, await s.used(), await s.spend()]).toEqual([0, 0, 0, 0]);
  });
  it("a paper with no text and no abstract could not be checked, and takes nothing", async () => {
    const s = setup({ paper: { state: "none", retracted: false } });
    const r = asResult(await s.run());
    expect([r.verdict, r.reason, r.evidence]).toEqual(["cannot_check", "check_failed", "unresolved"]);
    expect([s.calls.judge, await s.used()]).toEqual([0, 0]);
  });
});

describe("what is read, and what comes back", () => {
  it("names the paper and the version of its text the verdict is about (the browser's cache key)", async () => {
    const full = asResult(await setup().run());
    expect(full.paper).toEqual({ doi: "10.1000/x", textVersion: "h1" });
    const abs = asResult(await setup({ paper: ABSTRACT() }).run());
    expect(abs.paper).toEqual({ doi: "10.1000/x", textVersion: "none" });
    const none = asResult(await setup({ resolve: async () => null }).run());
    expect(none.paper).toBeNull();
    const figure = asResult(await setup().run("Dropout lowers overfitting by 47% in deep networks"));
    expect(figure.paper).toEqual({ doi: "10.1000/x", textVersion: "h1" });
  });
  it("full text: 'not found' with the numbers of the reading and the licence", async () => {
    const s = setup({ say: { verdict: "nahi_mila" } });
    const r = asResult(await s.run());
    expect([r.verdict, r.evidence, r.semanticUsed, r.scored, r.license]).toEqual(["nahi_mila", "full_text", true, 3, "CC-BY-4.0"]);
    expect(r.n).toBeGreaterThan(0);
    expect(r.judgeVersion).toMatch(/^aj-/);
  });
  it("full text: support with the sentence the judge cited", async () => {
    const s = setup({ say: { verdict: "support", idx: [1] } });
    const r = asResult(await s.run());
    expect([r.verdict, r.sentences.map((x) => x.idx)]).toEqual(["support", [1]]);
    expect(s.calls.direction).toBe(1);
  });
  it("abstract: judged on the abstract, labelled abstract, and 'not found' is allowed there", async () => {
    const s = setup({ paper: ABSTRACT(), say: { verdict: "nahi_mila" } });
    const r = asResult(await s.run());
    expect([r.verdict, r.evidence, r.n, r.scored, r.license, s.calls.embed]).toEqual(["nahi_mila", "abstract", 1, 1, null, 0]);
  });
  it("if the embedding fails the words choose the passages, and 'not found' is not shown", async () => {
    const s = setup({ embed: "fails", say: { verdict: "nahi_mila" } });
    const r = asResult(await s.run());
    expect([r.verdict, r.reason, r.semanticUsed]).toEqual(["cannot_check", "weak_evidence", false]);
    expect(s.calls.embed).toBe(1);
  });
  it("with no embedder at all, the same", async () => {
    const r = asResult(await setup({ embed: "off", say: { verdict: "nahi_mila" } }).run());
    expect([r.verdict, r.reason]).toEqual(["cannot_check", "weak_evidence"]);
  });
  it("a text that did not read in full never says 'not found'", async () => {
    const short = READY({ pages: 50 });
    const r = asResult(await setup({ paper: short, say: { verdict: "nahi_mila" } }).run());
    expect([r.verdict, r.reason, r.extractionComplete]).toEqual(["cannot_check", "weak_evidence", false]);
  });
  it("a retracted paper keeps its verdict and says so (from the reference check or the paper)", async () => {
    const a = asResult(await setup({ say: { verdict: "support", idx: [1] }, resolve: async () => ({ ...REF, retracted: true }) }).run());
    expect([a.verdict, a.retracted]).toEqual(["support", true]);
    const b = asResult(await setup({ paper: READY({ retracted: true }), say: { verdict: "support", idx: [1] } }).run());
    expect([b.verdict, b.retracted]).toEqual(["support", true]);
  });
  it("a claim with a figure that is nowhere in the paper is 'rests on a figure or table', with no model", async () => {
    const s = setup({ say: { verdict: "support", idx: [1] } });
    const r = asResult(await s.run("Dropout lowers overfitting by 47% in deep networks"));
    expect([r.verdict, r.reason]).toEqual(["cannot_check", "figure_table"]);
    expect([s.calls.judge, s.calls.embed]).toEqual([0, 0]);
  });
});

describe("the accuracy gate by kind of evidence", () => {
  const abstractShut = { open: true as const, hard: { abstract: false, full_text: true } };
  it("support and overstated on an abstract become could-not-check where the abstract's hard gate did not pass", async () => {
    const a = asResult(await setup({ paper: ABSTRACT(), gate: abstractShut, say: { verdict: "support", idx: [1000] } }).run());
    expect([a.verdict, a.reason, a.sentences]).toEqual(["cannot_check", "weak_evidence", []]);
    const o = asResult(await setup({ paper: ABSTRACT(), gate: abstractShut, say: { verdict: "overstated", idx: [1000], diff: { paper: "lowers", draft: "eliminates" } } }).run());
    expect([o.verdict, o.reason, o.diff]).toEqual(["cannot_check", "weak_evidence", null]);
  });
  it("does not touch the full text, nor a 'not found' on the abstract", async () => {
    const f = asResult(await setup({ gate: abstractShut, say: { verdict: "support", idx: [1] } }).run());
    expect(f.verdict).toBe("support");
    const n = asResult(await setup({ paper: ABSTRACT(), gate: abstractShut, say: { verdict: "nahi_mila" } }).run());
    expect(n.verdict).toBe("nahi_mila");
  });
  it("is the same in the other direction: a shut full-text gate, an open abstract gate", async () => {
    const g = { open: true as const, hard: { abstract: true, full_text: false } };
    expect(asResult(await setup({ gate: g, say: { verdict: "support", idx: [1] } }).run()).verdict).toBe("cannot_check");
    expect(asResult(await setup({ gate: g, paper: ABSTRACT(), say: { verdict: "support", idx: [1000] } }).run()).verdict).toBe("support");
  });
});

describe("the allowance and the ceiling", () => {
  it("an allowance that is used is could-not-check (allowance), and no model is asked", async () => {
    const s = setup({ maxPerDay: 1 });
    await s.run(); // takes the one
    const again = setup({ maxPerDay: 1 });
    await again.t.db.prepare("INSERT INTO audit_daily (user_id, day, n) VALUES ('u1', ?, 1)").bind(DAY).run();
    const r = asResult(await again.run());
    expect([r.verdict, r.reason]).toEqual(["cannot_check", "allowance"]);
    expect([again.calls.judge, again.calls.embed]).toEqual([0, 0]);
  });
  it("a day at its ceiling is could-not-check (ceiling), and takes no allowance", async () => {
    const s = setup();
    await chargeSpend(s.t.db, DAY, 5_000_000);
    const r = asResult(await s.run());
    expect([r.verdict, r.reason, s.calls.judge, await s.used()]).toEqual(["cannot_check", "ceiling", 0, 0]);
  });
  it("a check that asked a model keeps its allowance and is charged to the day", async () => {
    const s = setup({ say: { verdict: "nahi_mila" } });
    await s.run();
    expect(await s.used()).toBe(1);
    expect(await s.spend()).toBeGreaterThan(0);
  });
  it("a check settled by the figure rule gives its allowance back, and costs nothing", async () => {
    const s = setup();
    await s.run("Dropout lowers overfitting by 47% in deep networks");
    expect([await s.used(), await s.spend()]).toEqual([0, 0]);
  });
  it("a judge that throws is could-not-check, still counted and still charged", async () => {
    const s = setup({ say: () => { throw new Error(`boom ${CLAIM}`); } });
    const r = asResult(await s.run());
    expect([r.verdict, r.reason, await s.used()]).toEqual(["cannot_check", "check_failed", 1]);
    expect(await s.spend()).toBeGreaterThan(0);
  });
  it("a judge that is out of its AI allowance is could-not-check (allowance)", async () => {
    const s = setup({ say: () => { throw Object.assign(new Error("quota"), { name: "QuotaError" }); } });
    expect(asResult(await s.run())).toMatchObject({ verdict: "cannot_check", reason: "allowance" });
  });
});

describe("what is kept", () => {
  it("the claim and the reference text are in no row of the database afterwards, whatever the verdict", async () => {
    for (const say of [{ verdict: "nahi_mila" }, { verdict: "support", idx: [1] }, { verdict: "overstated", idx: [1], diff: { paper: "lowers", draft: "eliminates" } }] as Say[]) {
      const s = setup({ say });
      await s.run();
      const tables = ((await s.t.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all<{ name: string }>()).results ?? []).map((x) => x.name);
      for (const name of tables) {
        const rows = JSON.stringify((await s.t.db.prepare(`SELECT * FROM "${name}"`).all()).results);
        expect(rows, name).not.toContain(CANARY);
        expect(rows, name).not.toContain("Srivastava");
      }
    }
  });
});
