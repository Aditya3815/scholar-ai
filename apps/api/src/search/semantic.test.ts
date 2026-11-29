import { describe, expect, it } from "vitest";
import type { Paper } from "@scholar/shared";
import { semanticRerank } from "./semantic";

const paper = (id: string, title: string, score: number, abstract: string | null = null): Paper => ({ id, title, authors: [], year: 2020, venue: null, abstract, doi: null, score, sources: [], citationCount: null }) as unknown as Paper;

// A tiny "meaning": each text is a vector of how many words of three themes it has.
const THEMES = [["phonics", "reading", "literacy", "children"], ["quantum", "qubit", "entanglement"], ["market", "price", "trade"]];
const embed = async (texts: string[]) => texts.map((t) => THEMES.map((th) => th.filter((w) => t.toLowerCase().includes(w)).length + 0.01));

const list = [
  paper("a", "Quantum entanglement of qubit pairs", 1.0),
  paper("b", "Price and trade of the market", 0.9),
  paper("c", "Phonics and literacy in children", 0.8),
  paper("d", "Another quantum study", 0.7),
];

describe("semanticRerank", () => {
  it("moves the paper that is about the same thing as the query up, and removes nothing", async () => {
    const out = await semanticRerank(list, "teaching children to read: phonics", embed);
    expect(out.map((p) => p.id).sort()).toEqual(["a", "b", "c", "d"]);
    expect(out[0]!.id).toBe("c");
  });
  it("leaves the order alone when no embedder is given, the list is short, or the embedder fails or answers oddly", async () => {
    expect(await semanticRerank(list, "q query", undefined)).toBe(list);
    expect(await semanticRerank(list.slice(0, 2), "q query", embed)).toEqual(list.slice(0, 2));
    expect(await semanticRerank(list, "q query", async () => { throw new Error("down"); })).toBe(list);
    expect(await semanticRerank(list, "q query", async () => [[1, 2]])).toBe(list);
  });
  it("leaves it alone when every paper is as close to the query as every other", async () => {
    expect(await semanticRerank(list, "q query", async (t) => t.map(() => [1, 0, 0]))).toBe(list);
  });
  it("keeps the scores in order, between the best score and the score of the papers left alone", async () => {
    const many = Array.from({ length: 30 }, (_, i) => paper(`p${i}`, i === 29 ? "Phonics reading literacy children" : `Topic ${i} quantum`, 1 - i / 100));
    const out = await semanticRerank(many, "children reading phonics", embed);
    expect(out).toHaveLength(30);
    for (let i = 1; i < out.length; i++) expect(out[i - 1]!.score).toBeGreaterThanOrEqual(out[i]!.score);
    expect(out.slice(24).map((p) => p.id)).toEqual(many.slice(24).map((p) => p.id)); // beyond the first 24 stay where they were
  });
  it("does not wait for a slow embedder for ever", async () => {
    const t0 = Date.now();
    const out = await semanticRerank(list, "q query", () => new Promise(() => {}));
    expect(out).toBe(list);
    expect(Date.now() - t0).toBeLessThan(6000);
  }, 8000);
});
