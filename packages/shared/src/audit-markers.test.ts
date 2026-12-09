import { describe, expect, it } from "vitest";
import { findMarkers, parseReferenceList } from "./audit-markers";

const NUMBERED = [
  "[1] Sharma, A., & Rao, B. (2019). Dropout in small networks. Journal of ML, 4(2), 1-10.",
  "[2] Patel, C. (2020). Batch size and error. Proc. of X, 11-20.",
  "[3] Singh, D., et al. (2021). Learning rates revisited. Journal of Y, 9, 100-110.",
  "[4] Gupta, E. (2018). Early stopping. Journal of Z.",
  "[5] Iyer, F. (2017). Weight decay. Journal of W.",
  "[6] Khan, G. (2016). Momentum. Journal of V.",
  "[7] Das, H. (2015). Adam variants. Journal of U.",
  "[8] Roy, I. (2014). Normalisation. Journal of T.",
].join("\n");

const AUTHOR_YEAR = [
  "Sharma, A., & Rao, B. (2019). Dropout in small networks. Journal of ML, 4(2), 1-10.",
  "Sharma, A., Patel, C., & Singh, D. (2021a). Learning rates revisited. Journal of Y, 9, 100-110.",
  "Sharma, A., Gupta, E., & Iyer, F. (2021b). Early stopping again. Journal of Z.",
  "Rao, B. (2019). Weight decay. Journal of W.",
  "van der Berg, K. (2020). Momentum. Journal of V.",
].join("\n");

describe("parseReferenceList", () => {
  it("reads a numbered list with [n] markers", () => {
    const r = parseReferenceList(NUMBERED);
    expect(r).toHaveLength(8);
    expect(r[0]).toMatchObject({ key: "1", number: 1, firstAuthor: "Sharma", year: "2019" });
    expect(r[2]).toMatchObject({ key: "3", number: 3, firstAuthor: "Singh", year: "2021" });
  });

  it("reads a list numbered 1. and 2)", () => {
    const r = parseReferenceList("1. Sharma, A. (2019). Title one. J.\n2) Rao, B. (2020). Title two. J.");
    expect(r.map((e) => [e.number, e.firstAuthor, e.year])).toEqual([[1, "Sharma", "2019"], [2, "Rao", "2020"]]);
  });

  it("joins a wrapped line to its entry", () => {
    const r = parseReferenceList("[1] Sharma, A., & Rao, B. (2019). A very long title that\nwraps onto a second line. Journal.\n[2] Patel, C. (2020). Short. J.");
    expect(r).toHaveLength(2);
    expect(r[0]!.text).toContain("wraps onto a second line");
  });

  it("reads an author-year list, with the year letter, and no number", () => {
    const r = parseReferenceList(AUTHOR_YEAR);
    expect(r).toHaveLength(5);
    expect(r.map((e) => [e.firstAuthor, e.year, e.number])).toEqual([["Sharma", "2019", null], ["Sharma", "2021a", null], ["Sharma", "2021b", null], ["Rao", "2019", null], ["van der Berg", "2020", null]]);
  });

  it("separates author-year entries by a blank line or a hanging indent", () => {
    const blank = parseReferenceList("Sharma, A. (2019). One. J.\n\nRao, B. (2020). Two. J.");
    expect(blank).toHaveLength(2);
    const hanging = parseReferenceList("Sharma, A. (2019). A long title\n    continued here. J.\nRao, B. (2020). Two. J.");
    expect(hanging).toHaveLength(2);
    expect(hanging[0]!.text).toContain("continued here");
  });

  it("gives every entry a distinct key, even for the same author and year", () => {
    const r = parseReferenceList("Sharma, A. (2021). One. J.\nSharma, B. (2021). Two. J.");
    expect(new Set(r.map((e) => e.key)).size).toBe(2);
  });

  it("is empty for empty text and drops blank lines", () => {
    expect(parseReferenceList("")).toEqual([]);
    expect(parseReferenceList("\n  \n")).toEqual([]);
  });

  it("does not mistake a year at the start of the text for a numbered entry", () => {
    expect(parseReferenceList("2019. Sharma, A. Title. J.")).toHaveLength(1);
  });
});

describe("findMarkers: numbered", () => {
  const refs = parseReferenceList(NUMBERED);
  const one = (p: string) => {
    const m = findMarkers(p, refs);
    expect(m).toHaveLength(1);
    return m[0]!;
  };

  it("reads [3]", () => {
    const text = "Dropout helps [3].";
    const m = one(text);
    expect(m).toMatchObject({ refs: ["3"], ambiguous: false, unmatched: false });
    expect(text.slice(m.start, m.end)).toBe("[3]");
  });
  it("reads a range, with an en dash or a hyphen", () => {
    expect(one("See [3–5].").refs).toEqual(["3", "4", "5"]);
    expect(one("See [3-5].").refs).toEqual(["3", "4", "5"]);
  });
  it("reads a list and a mixed list", () => {
    expect(one("See [2, 7].").refs).toEqual(["2", "7"]);
    expect(one("See [1,3-4,8].").refs).toEqual(["1", "3", "4", "8"]);
  });
  it("flags a number that is not in the list, and keeps the ones that are", () => {
    expect(one("See [9].")).toMatchObject({ refs: [], unmatched: true });
    expect(one("See [7, 9].")).toMatchObject({ refs: ["7"], unmatched: true });
  });
  it("does not read a backwards or huge range", () => {
    expect(one("See [5-3].")).toMatchObject({ unmatched: true });
    expect(one("See [1-9999].")).toMatchObject({ unmatched: true });
  });
  it("finds several markers in order", () => {
    const m = findMarkers("A [1]. B [2, 3]. C [8].", refs);
    expect(m.map((x) => x.refs)).toEqual([["1"], ["2", "3"], ["8"]]);
    expect(m[0]!.start).toBeLessThan(m[1]!.start);
  });
  it("ignores brackets that are not citations", () => {
    expect(findMarkers("The set [a, b] and [x] and [] and [1.5] were used.", refs)).toEqual([]);
  });
});

describe("findMarkers: author-year", () => {
  const refs = parseReferenceList(AUTHOR_YEAR);
  const keyOf = (first: string, year: string) => refs.find((e) => e.firstAuthor === first && e.year === year)!.key;
  const all = (p: string) => findMarkers(p, refs);
  const one = (p: string) => {
    const m = all(p);
    expect(m).toHaveLength(1);
    return m[0]!;
  };

  it("reads (Sharma et al., 2021a) as the 2021a entry and not 2021b", () => {
    const m = one("It works (Sharma et al., 2021a).");
    expect(m).toMatchObject({ refs: [keyOf("Sharma", "2021a")], ambiguous: false, unmatched: false });
  });
  it("reads (Rao, 2019) as the single-author entry", () => {
    expect(one("It works (Rao, 2019).").refs).toEqual([keyOf("Rao", "2019")]);
  });
  it("reads two authors with and, or an ampersand", () => {
    expect(one("It works (Sharma and Rao, 2019).").refs).toEqual([keyOf("Sharma", "2019")]);
    expect(one("It works (Sharma & Rao, 2019).").refs).toEqual([keyOf("Sharma", "2019")]);
  });
  it("reads two citations in one bracket", () => {
    const m = one("It works (Sharma and Rao, 2019; Rao, 2019).");
    expect(m.refs).toEqual([keyOf("Sharma", "2019"), keyOf("Rao", "2019")]);
  });
  it("reads (Sharma, 2021; Rao, 2019) as a letterless year: ambiguous, with every candidate", () => {
    const m = one("It works (Sharma, 2021; Rao, 2019).");
    expect(m.ambiguous).toBe(true);
    expect(m.refs).toEqual(expect.arrayContaining([keyOf("Sharma", "2021a"), keyOf("Sharma", "2021b"), keyOf("Rao", "2019")]));
  });
  it("is ambiguous when two entries are the same author and year with no letter", () => {
    const dup = parseReferenceList("Sharma, A. (2021). One. J.\nSharma, B. (2021). Two. J.");
    const m = findMarkers("It works (Sharma et al., 2021).", dup);
    expect(m[0]).toMatchObject({ ambiguous: true, unmatched: false });
    expect(m[0]!.refs).toHaveLength(2);
  });
  it("is unmatched when no entry has that author and year", () => {
    expect(one("It works (Verma et al., 2018).")).toMatchObject({ refs: [], unmatched: true });
    expect(one("It works (Sharma et al., 2005).")).toMatchObject({ refs: [], unmatched: true });
  });
  it("reads a multi-word surname by its last word", () => {
    expect(one("It works (van der Berg, 2020).").refs).toEqual([keyOf("van der Berg", "2020")]);
  });
  it("reads a page number or a lead-in after the year", () => {
    expect(one("It works (Rao, 2019, p. 4).").refs).toEqual([keyOf("Rao", "2019")]);
    expect(one("It works (see Rao, 2019).").refs).toEqual([keyOf("Rao", "2019")]);
    expect(one("It works (e.g., Rao, 2019).").refs).toEqual([keyOf("Rao", "2019")]);
  });
  it("ignores parentheses that are not citations", () => {
    expect(all("We used 40 samples (n = 40) in 2019 (see below) and (2021).")).toEqual([]);
    expect(all("The year (2021) was long.")).toEqual([]);
  });
});

describe("findMarkers: narrative citations", () => {
  const refs = parseReferenceList(AUTHOR_YEAR);
  const keyOf = (first: string, year: string) => refs.find((e) => e.firstAuthor === first && e.year === year)!.key;

  it("reads Sharma et al. (2021a) and covers the author's name in the range", () => {
    const text = "Sharma et al. (2021a) showed that it works.";
    const m = findMarkers(text, refs);
    expect(m).toHaveLength(1);
    expect(m[0]!.refs).toEqual([keyOf("Sharma", "2021a")]);
    expect(text.slice(m[0]!.start, m[0]!.end)).toBe("Sharma et al. (2021a)");
  });
  it("reads two authors: Sharma and Rao (2019)", () => {
    const text = "Sharma and Rao (2019) found it.";
    const m = findMarkers(text, refs);
    expect(m[0]!.refs).toEqual([keyOf("Sharma", "2019")]);
    expect(text.slice(m[0]!.start, m[0]!.end)).toBe("Sharma and Rao (2019)");
  });
  it("reads a single author after a lead-in: as shown by Rao (2019)", () => {
    const m = findMarkers("as shown by Rao (2019) earlier", refs);
    expect(m[0]!.refs).toEqual([keyOf("Rao", "2019")]);
  });
  it("reads a possessive: Rao's (2019) study", () => {
    const text = "Rao's (2019) study";
    const m = findMarkers(text, refs);
    expect(m[0]!.refs).toEqual([keyOf("Rao", "2019")]);
    expect(text.slice(m[0]!.start, m[0]!.end)).toBe("Rao's (2019)");
  });
  it("does not match a year that is not in brackets after a name: In 2021, Sharma reported", () => {
    expect(findMarkers("In 2021, Sharma reported that it works.", refs)).toEqual([]);
    expect(findMarkers("Sharma reported in 2019 that it works.", refs)).toEqual([]);
  });
  it("is unmatched for a narrative citation with no entry", () => {
    expect(findMarkers("Verma et al. (2018) showed it.", refs)[0]).toMatchObject({ unmatched: true, refs: [] });
  });
  it("finds a narrative and a bracketed citation in the same paragraph, in order, without overlap", () => {
    const text = "Rao (2019) argued so, and others agree (Sharma and Rao, 2019).";
    const m = findMarkers(text, refs);
    expect(m).toHaveLength(2);
    expect(m[0]!.end).toBeLessThanOrEqual(m[1]!.start);
  });
  it("does not take a sentence-start word before a bare year bracket as an author", () => {
    expect(findMarkers("However (2021) it changed.", refs)).toEqual([]);
  });
});

describe("findMarkers: no reference list", () => {
  it("marks every citation unmatched when the list is empty", () => {
    expect(findMarkers("It works [3] and (Rao, 2019).", [])).toMatchObject([{ unmatched: true, refs: [] }, { unmatched: true, refs: [] }]);
  });
});
