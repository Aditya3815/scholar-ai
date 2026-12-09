import { describe, expect, it } from "vitest";
import { gateKey, readGate } from "./gate";

const kv = (m: Record<string, string>) => ({ get: async (k: string) => m[k] ?? null }) as unknown as KVNamespace;
const V = "aj-0123456789abcdef";
const pass = JSON.stringify({ pass: true, hard: { abstract: true, full_text: true }, at: "2026-12-20T10:00:00Z" });

describe("the accuracy gate", () => {
  it("is open for a passing result of this judge version", async () => {
    expect(await readGate({ CACHE: kv({ [gateKey(V)]: pass }) }, V)).toEqual({ open: true, hard: { abstract: true, full_text: true } });
  });
  it("is closed for the result of another judge version, and for none", async () => {
    expect((await readGate({ CACHE: kv({ [gateKey("aj-other")]: pass }) }, V)).open).toBe(false);
    expect((await readGate({ CACHE: kv({}) }, V)).open).toBe(false);
    expect((await readGate({}, V)).open).toBe(false);
  });
  it("is closed when the store fails or the value is not exactly a pass", async () => {
    expect((await readGate({ CACHE: { get: async () => { throw new Error("503"); } } as unknown as KVNamespace }, V)).open).toBe(false);
    for (const bad of ["", "not json", "null", "[]", "true", '{"pass":"true"}', '{"pass":false,"hard":{"abstract":true,"full_text":true}}', "{}", '{"hard":{"abstract":true,"full_text":true}}']) {
      expect((await readGate({ CACHE: kv({ [gateKey(V)]: bad }) }, V)).open, bad).toBe(false);
    }
  });
  it("reads a kind as failed unless it is exactly true", async () => {
    const r = await readGate({ CACHE: kv({ [gateKey(V)]: JSON.stringify({ pass: true, hard: { abstract: "yes", full_text: true } }) }) }, V);
    expect(r).toEqual({ open: true, hard: { abstract: false, full_text: true } });
    expect(await readGate({ CACHE: kv({ [gateKey(V)]: JSON.stringify({ pass: true }) }) }, V)).toEqual({ open: true, hard: { abstract: false, full_text: false } });
  });
  it("can be opened by hand in development mode only", async () => {
    expect((await readGate({ ENABLE_DEV_ROUTES: "1", AUDIT_GATE_BYPASS: "1" }, V)).open).toBe(true);
    expect((await readGate({ AUDIT_GATE_BYPASS: "1" }, V)).open).toBe(false);
    expect((await readGate({ ENABLE_DEV_ROUTES: "0", AUDIT_GATE_BYPASS: "1" }, V)).open).toBe(false);
    expect((await readGate({ ENABLE_DEV_ROUTES: "1" }, V)).open).toBe(false);
  });
});
