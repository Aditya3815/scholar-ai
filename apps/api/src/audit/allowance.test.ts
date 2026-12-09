import { describe, expect, it } from "vitest";
import { testD1 } from "../test-d1";
import { AUDIT_DAILY_MAX, AUDIT_DAILY_USD_DEFAULT, chargeSpend, dailyCeilingUsd, estimateMicroUsd, outcomeRefunds, refundCitation, reserveCitation, underCeiling, type CheckOutcome } from "./allowance";

const DAY = "2026-12-09";
const fresh = () => testD1().db;
const count = async (db: D1Database, user: string, day = DAY) => (await db.prepare("SELECT n FROM audit_daily WHERE user_id = ? AND day = ?").bind(user, day).first<{ n: number }>())?.n ?? 0;

describe("reserveCitation", () => {
  it("gives 30 and refuses the 31st", async () => {
    const db = fresh();
    const got: boolean[] = [];
    for (let i = 0; i < 31; i++) got.push(await reserveCitation(db, "u1", DAY, AUDIT_DAILY_MAX));
    expect(got.filter(Boolean)).toHaveLength(30);
    expect(got[29]).toBe(true);
    expect(got[30]).toBe(false);
    expect(await count(db, "u1")).toBe(30);
  });
  it("gives exactly 30 of 40 requests made at once", async () => {
    const db = fresh();
    const got = await Promise.all(Array.from({ length: 40 }, () => reserveCitation(db, "u1", DAY, AUDIT_DAILY_MAX)));
    expect(got.filter(Boolean)).toHaveLength(30);
    expect(await count(db, "u1")).toBe(30);
  });
  it("counts each account and each day apart", async () => {
    const db = fresh();
    for (let i = 0; i < 30; i++) await reserveCitation(db, "u1", DAY, 30);
    expect(await reserveCitation(db, "u1", DAY, 30)).toBe(false);
    expect(await reserveCitation(db, "u2", DAY, 30)).toBe(true);
    expect(await reserveCitation(db, "u1", "2026-12-10", 30)).toBe(true);
  });
  it("a limit below 1 gives nothing, not the first one", async () => {
    const db = fresh();
    for (const max of [0, -1, Number.NaN]) expect(await reserveCitation(db, "u1", DAY, max)).toBe(false);
    expect(await count(db, "u1")).toBe(0);
  });
});

describe("refundCitation", () => {
  it("gives one back, never below zero, and only to that account and day", async () => {
    const db = fresh();
    await reserveCitation(db, "u1", DAY, 30);
    await reserveCitation(db, "u1", DAY, 30);
    await reserveCitation(db, "u2", DAY, 30);
    await refundCitation(db, "u1", DAY);
    expect([await count(db, "u1"), await count(db, "u2")]).toEqual([1, 1]);
    await refundCitation(db, "u1", DAY);
    await refundCitation(db, "u1", DAY);
    await refundCitation(db, "nobody", DAY);
    expect(await count(db, "u1")).toBe(0);
  });
  it("makes room for one more after the day was full", async () => {
    const db = fresh();
    for (let i = 0; i < 30; i++) await reserveCitation(db, "u1", DAY, 30);
    await refundCitation(db, "u1", DAY);
    expect(await reserveCitation(db, "u1", DAY, 30)).toBe(true);
    expect(await reserveCitation(db, "u1", DAY, 30)).toBe(false);
  });
});

describe("the day's ceiling", () => {
  it("is open at 4.99 dollars and shut at 5.00", async () => {
    const db = fresh();
    expect(await underCeiling(db, DAY, 5)).toBe(true);
    await chargeSpend(db, DAY, 4_990_000);
    expect(await underCeiling(db, DAY, 5)).toBe(true);
    await chargeSpend(db, DAY, 10_000);
    expect(await underCeiling(db, DAY, 5)).toBe(false);
  });
  it("is per day, and charges add up", async () => {
    const db = fresh();
    await chargeSpend(db, DAY, 3_000_000);
    await chargeSpend(db, DAY, 2_000_000);
    expect(await underCeiling(db, DAY, 5)).toBe(false);
    expect(await underCeiling(db, "2026-12-10", 5)).toBe(true);
  });
  it("is shut for a cap that is not a positive number", async () => {
    const db = fresh();
    for (const cap of [0, -5, Number.NaN]) expect(await underCeiling(db, DAY, cap)).toBe(false);
  });
  it("ignores a charge that is zero, negative or not a number, and rounds a fraction", async () => {
    const db = fresh();
    for (const x of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) await chargeSpend(db, DAY, x);
    expect(await db.prepare("SELECT COUNT(*) AS c FROM audit_spend").first<{ c: number }>()).toEqual({ c: 0 });
    await chargeSpend(db, DAY, 10.6);
    expect((await db.prepare("SELECT micro_usd FROM audit_spend WHERE day = ?").bind(DAY).first<{ micro_usd: number }>())?.micro_usd).toBe(11);
  });
  it("takes the cap from AUDIT_DAILY_USD, and a bad value is the default", () => {
    expect(dailyCeilingUsd({})).toBe(AUDIT_DAILY_USD_DEFAULT);
    expect(dailyCeilingUsd({ AUDIT_DAILY_USD: "2.5" })).toBe(2.5);
    expect(dailyCeilingUsd({ AUDIT_DAILY_USD: " 12 " })).toBe(12);
    for (const bad of ["", "abc", "-1", "0", "1e9", "Infinity", "5 dollars", "99999"]) expect(dailyCeilingUsd({ AUDIT_DAILY_USD: bad }), bad).toBe(AUDIT_DAILY_USD_DEFAULT);
  });
});

describe("estimateMicroUsd", () => {
  it("charges an aborted call from its tokens, never nothing", () => {
    expect(estimateMicroUsd(4000)).toBeGreaterThan(0);
    expect(estimateMicroUsd(1)).toBeGreaterThan(0);
  });
  it("charges nothing for no tokens or a nonsense count", () => {
    for (const t of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(estimateMicroUsd(t)).toBe(0);
  });
  it("grows with the tokens", () => {
    expect(estimateMicroUsd(8000)).toBeGreaterThan(estimateMicroUsd(4000));
  });
});

describe("outcomeRefunds", () => {
  it("refunds when no model was asked", () => {
    for (const o of ["pending", "reference_unresolved", "ceiling", "gate", "abstained_before_model"] as CheckOutcome[]) expect(outcomeRefunds(o), o).toBe(true);
  });
  it("does not refund once a model call started, whatever came back", () => {
    for (const o of ["judged", "judge_failed", "judge_timeout", "aborted", "quota"] as CheckOutcome[]) expect(outcomeRefunds(o), o).toBe(false);
  });
});

describe("what is stored", () => {
  it("holds counts only: the tables have no column for text", async () => {
    const db = fresh();
    const cols = async (t: string) => ((await db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all<{ name: string }>()).results ?? []).map((r) => r.name).sort();
    expect(await cols("audit_daily")).toEqual(["day", "n", "user_id"]);
    expect(await cols("audit_spend")).toEqual(["day", "micro_usd"]);
  });
});
