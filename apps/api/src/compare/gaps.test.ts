import { describe, expect, it } from "vitest";
import { QuotaError } from "../platform/llm";
import type { Complete } from "../platform/llm/port";
import type { ComparePaper } from "./compare";
import { ABSENCE_CLAIM, buildGapsPrompt, findGaps, readGaps } from "./gaps";

const A: ComparePaper = { n: 1, title: "Paper A", year: 2020, abstract: "Sleep improved recall by 12 percent in adults. Whether this holds in older adults is unknown. Only one night was measured." };
const B: ComparePaper = { n: 2, title: "Paper B", year: 2022, abstract: "Naps helped recall a little in students. Effects over several weeks remain unclear. The sample was small." };
const reply = (json: unknown): Complete => async () => ({ json, model: "m" });
const good = { gaps: [{ n: 1, sentences: [2, 3] }, { n: 2, sentences: [2] }], hypotheses: [{ text: "It may be worth checking whether sleep helps older adults too.", support: [{ n: 1, s: 2 }], against: [{ n: 2, s: 1 }] }] };

describe("findGaps", () => {
  it("shows numbered sentences", () => expect(buildGapsPrompt([A])).toContain("S2 Whether this holds in older adults is unknown."));

  it("gaps and supports are sentences of the abstracts, never words of the model", async () => {
    const r = await findGaps({ papers: [A, B], complete: reply(good) });
    expect(r.reason).toBeNull();
    expect(r.gaps[0]).toEqual({ n: 1, sentences: ["Whether this holds in older adults is unknown.", "Only one night was measured."] });
    expect(r.hypotheses).toHaveLength(1);
    expect(r.hypotheses[0]!.support).toEqual([{ n: 1, sentence: "Whether this holds in older adults is unknown." }]);
    expect(r.hypotheses[0]!.against).toEqual([{ n: 2, sentence: "Naps helped recall a little in students." }]);
  });

  it("drops a hypothesis with no real sentence behind it", () => {
    const r = readGaps({ gaps: [], hypotheses: [{ text: "It may be worth checking whether naps matter.", support: [{ n: 1, s: 99 }, { n: 9, s: 1 }], against: [] }, { text: "It may be worth checking whether X.", support: [], against: [] }] }, [A, B]);
    expect(r!.hypotheses).toEqual([]);
  });

  it("drops a claim that nobody has done something, however it is worded", () => {
    for (const t of ["No one has studied this in older adults.", "This is the first study of naps.", "A novel direction for sleep research.", "It has never been tested in children.", "There is no research on this."]) expect(ABSENCE_CLAIM.test(t)).toBe(true);
    const r = readGaps({ gaps: [], hypotheses: [{ text: "No one has studied this in older adults.", support: [{ n: 1, s: 2 }], against: [] }, { text: "It may be worth checking whether sleep helps older adults.", support: [{ n: 1, s: 2 }], against: [] }] }, [A]);
    expect(r!.hypotheses.map((h) => h.text)).toEqual(["It may be worth checking whether sleep helps older adults."]);
    expect(ABSENCE_CLAIM.test("It may be worth checking whether sleep helps older adults.")).toBe(false);
  });

  it("keeps at most five hypotheses and three sentences a paper, and one entry per paper", () => {
    const h = (i: number) => ({ text: `It may be worth checking whether thing ${i} holds.`, support: [{ n: 1, s: 2 }], against: [] });
    const r = readGaps({ gaps: [{ n: 1, sentences: [1, 2, 3, 1] }, { n: 1, sentences: [1] }], hypotheses: [1, 2, 3, 4, 5, 6, 7].map(h) }, [A]);
    expect(r!.hypotheses).toHaveLength(5);
    expect(r!.gaps).toHaveLength(1);
    expect(r!.gaps[0]!.sentences).toHaveLength(3);
  });

  it("is not usable when the model's answer is not of the shape", () => {
    expect(readGaps({ nope: 1 }, [A])).toBeNull();
    expect(readGaps(null, [A])).toBeNull();
  });

  it("needs two abstracts, and never throws", async () => {
    expect((await findGaps({ papers: [A, { ...B, abstract: "" }], complete: reply(good) })).reason).toBe("no_abstract");
    expect((await findGaps({ papers: [A, B], complete: async () => { throw new Error("x"); } })).reason).toBe("failed");
    expect((await findGaps({ papers: [A, B], complete: async () => { throw new QuotaError("q"); } })).reason).toBe("quota");
    expect((await findGaps({ papers: [A, B], complete: reply({}) })).reason).toBe("unusable");
  });
});
