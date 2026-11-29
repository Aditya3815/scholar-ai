import { beforeEach, describe, expect, it } from "vitest";
import type { Paper } from "@scholar/shared";
import { MAX_COMPARE, canCompare, clearPicks, isPicked, togglePick } from "./compare";

const paper = (id: string, abstract = "A long enough abstract that a comparison could read it."): Paper => ({ id, doi: null, pmid: null, title: `Paper ${id}`, authors: [], year: 2020, venue: null, abstract, citationCount: null, oaUrl: null, retracted: false, retractionSources: [], sources: [], score: 0 });

describe("compare picks", () => {
  beforeEach(() => clearPicks());
  it("adds and removes a paper", () => {
    const a = paper("a");
    expect(togglePick(a)).toBe("added");
    expect(isPicked(a)).toBe(true);
    expect(togglePick(a)).toBe("removed");
    expect(isPicked(a)).toBe(false);
  });
  it("refuses a fifth paper and keeps the four", () => {
    for (let i = 0; i < MAX_COMPARE; i++) togglePick(paper(String(i)));
    expect(togglePick(paper("extra"))).toBe("full");
    expect(isPicked(paper("extra"))).toBe(false);
    expect(isPicked(paper("0"))).toBe(true);
  });
  it("only a paper with an abstract can be compared", () => {
    expect(canCompare(paper("a"))).toBe(true);
    expect(canCompare(paper("b", ""))).toBe(false);
    expect(canCompare(paper("c", "short"))).toBe(false);
  });
});
