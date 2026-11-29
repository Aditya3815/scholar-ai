import { describe, expect, it } from "vitest";
import { QuotaError } from "../platform/llm";
import type { Complete } from "../platform/llm/port";
import { buildPrompt, compareAbstracts, readCells, type ComparePaper } from "./compare";

const A: ComparePaper = { n: 1, title: "Paper A", year: 2020, abstract: "We ask whether sleep affects memory. We tested 40 adults in a lab. Sleep improved recall by 12 percent. Only young adults were studied." };
const B: ComparePaper = { n: 2, title: "Paper B", year: 2022, abstract: "This study measures recall after naps. A survey of 300 students was used. Naps helped a little." };

const reply = (json: unknown): Complete => async () => ({ json, model: "m" });

describe("compareAbstracts", () => {
  it("shows the numbered sentences of every abstract to the model", () => {
    const p = buildPrompt([A, B]);
    expect(p).toContain("[1] Paper A (2020)");
    expect(p).toContain("S3 Sleep improved recall by 12 percent.");
    expect(p).toContain("[2] Paper B (2022)");
  });

  it("turns numbers into sentences of the abstract, never words of the model", async () => {
    const r = await compareAbstracts({
      papers: [A, B],
      complete: reply({ papers: [{ n: 1, aim: [1], method: [2], data: [2], finding: [3], limits: [4] }, { n: 2, aim: [1], method: [2], data: [2], finding: [3], limits: [] }] }),
    });
    expect(r.reason).toBeNull();
    expect(r.rows[0]!.cells.finding).toEqual(["Sleep improved recall by 12 percent."]);
    expect(r.rows[0]!.cells.limits).toEqual(["Only young adults were studied."]);
    expect(r.rows[1]!.cells.limits).toEqual([]);
  });

  it("drops numbers that are not sentences, duplicates and anything past two sentences", () => {
    const cells = readCells({ papers: [{ n: 1, aim: [9, 1, 1, 2, 3], method: ["x"], data: [], finding: [0, -1], limits: [] }, { n: 7, aim: [1] }] }, [A]);
    expect([...cells.keys()]).toEqual([1]);
    expect(cells.get(1)!.aim).toEqual(["We ask whether sleep affects memory.", "We tested 40 adults in a lab."]);
    expect(cells.get(1)!.method).toEqual([]);
    expect(cells.get(1)!.finding).toEqual([]);
  });

  it("says no_abstract when fewer than two papers have an abstract, without calling the model", async () => {
    let called = false;
    const r = await compareAbstracts({ papers: [A, { ...B, abstract: "" }], complete: async () => { called = true; return { json: {}, model: "m" }; } });
    expect(called).toBe(false);
    expect(r.reason).toBe("no_abstract");
    expect(r.rows.every((x) => !x.read)).toBe(true);
  });

  it("a paper without an abstract is left out of the model's view and shown as not read", async () => {
    const C: ComparePaper = { n: 3, title: "Paper C", year: null, abstract: "" };
    const r = await compareAbstracts({ papers: [A, B, C], complete: reply({ papers: [{ n: 1, aim: [1], method: [], data: [], finding: [], limits: [] }, { n: 2, aim: [1], method: [], data: [], finding: [], limits: [] }] }) });
    expect(r.rows.map((x) => x.read)).toEqual([true, true, false]);
  });

  it("never throws: a failed call, a quota stop and unusable output each give a reason", async () => {
    expect((await compareAbstracts({ papers: [A, B], complete: async () => { throw new Error("boom"); } })).reason).toBe("failed");
    expect((await compareAbstracts({ papers: [A, B], complete: async () => { throw new QuotaError("used up"); } })).reason).toBe("quota");
    expect((await compareAbstracts({ papers: [A, B], complete: reply({ nope: 1 }) })).reason).toBe("unusable");
  });
});
