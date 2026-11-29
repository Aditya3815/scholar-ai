import { describe, expect, it } from "vitest";
import { ASKS_REFERENCES, sectionHeadings, sectionOf } from "./sections";

const kinds = (t: string) => sectionHeadings(t).map((h) => h.kind);

describe("sectionHeadings", () => {
  it("finds numbered headings in the usual spellings", () => {
    expect(kinds("1 Introduction Deep nets are used. 2. Methods We trained. 3 Results The accuracy was 0.94. 4. Conclusion Done.")).toEqual(["introduction", "methods", "results", "conclusion"]);
    expect(kinds("II. METHODS We recruited 40 people. III. RESULTS Scores rose.")).toEqual(["methods", "results"]);
  });
  it("finds headings written in capitals", () => {
    expect(kinds("ABSTRACT We study x. INTRODUCTION Y matters.")).toEqual(["abstract", "introduction"]);
    expect(kinds("RELATED WORK Earlier papers did z.")).toEqual(["background"]);
  });
  it("finds a bare References or Abstract at the start of a page or of a sentence", () => {
    expect(kinds("References [1] A. Author, A title, 2020.")).toEqual(["references"]);
    expect(kinds("We stop here. References [1] A. Author.")).toEqual(["references"]);
    expect(kinds("Abstract Background: we study x.")).toEqual(["abstract"]);
  });
  it("does not take a word in running prose for a heading", () => {
    expect(kinds("The methods we describe in the introduction and the results of the model are discussed in the references of others.")).toEqual([]);
    expect(kinds("We use the Model of Smith et al. and compare Results with Discussion groups.")).toEqual([]);
    expect(kinds("In 2020 the summary of findings was published")).toEqual([]);
  });
  it("is the same every time (no state is kept between calls)", () => {
    const t = "2. Methods We trained. 3. Results Good.";
    expect(kinds(t)).toEqual(kinds(t));
  });
});

describe("sectionOf", () => {
  it("is the last heading in the passage, else the carried section, else null", () => {
    expect(sectionOf("end of results. 4. Discussion We think", "results")).toBe("discussion");
    expect(sectionOf("plain text of the results go on", "results")).toBe("results");
    expect(sectionOf("plain text", null)).toBeNull();
  });
});

describe("ASKS_REFERENCES", () => {
  it("is true for a question about the reference list or citations, false for an ordinary one", () => {
    expect(ASKS_REFERENCES.test("Which references does the paper cite on dropout?")).toBe(true);
    expect(ASKS_REFERENCES.test("What was the accuracy on the test set?")).toBe(false);
  });
});
