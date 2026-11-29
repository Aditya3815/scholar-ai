/**
 * Which part of a paper a passage is from, found by rules (a heading's wording), never by a model: the same text always gets the same
 * answer, it costs nothing, and it can be tested. The page text arrives with its line ends turned into spaces, so a heading is found
 * inside the text. To stay out of running prose only two shapes count: a heading that is numbered ("2. Methods", "II. METHODS",
 * "3.1 Participants" is not one of ours, only the top level) or written in capitals ("RESULTS"); and, for the few words that are
 * almost never prose, the bare word at the start of a page or of a sentence ("References [1] A. Author").
 */
export const SECTION_KINDS = ["abstract", "introduction", "background", "methods", "results", "discussion", "conclusion", "references", "appendix"] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

export const SECTION_LABEL: Record<SectionKind, string> = {
  abstract: "Abstract",
  introduction: "Introduction",
  background: "Background",
  methods: "Methods",
  results: "Results",
  discussion: "Discussion",
  conclusion: "Conclusion",
  references: "References",
  appendix: "Appendix",
};

const WORDS: Record<SectionKind, string> = {
  abstract: "abstract|summary",
  introduction: "introduction",
  background: "background|related\\s+work|literature\\s+review|preliminaries",
  methods: "methods?|methodology|materials\\s+and\\s+methods|experimental\\s+(?:setup|design)|approach|model|study\\s+design",
  results: "results?|experiments?|results\\s+and\\s+discussion|findings|evaluation",
  discussion: "discussion|limitations",
  conclusion: "conclusions?|concluding\\s+remarks|future\\s+work|conclusions?\\s+and\\s+future\\s+work",
  references: "references|bibliography|literature\\s+cited|works\\s+cited",
  appendix: "appendix|appendices|supplementary\\s+(?:material|information)",
};

type Rule = { kind: SectionKind; numbered: RegExp; caps: RegExp; bare: RegExp | null };

// A numbered heading: "2" "2." "II." "B." in front, then the words, then a capital, a digit, a bracket or the end. (A line of running prose starting with a number is rare enough.)
const NUM = String.raw`(?:\d{1,2}\.?|[IVX]{1,4}\.|[A-H]\.)\s+`;
const RULES: Rule[] = SECTION_KINDS.map((kind) => {
  const w = WORDS[kind];
  const after = String.raw`(?=\s+[\p{Lu}\p{N}\[(“"]|\s*$)`;
  return {
    kind,
    numbered: new RegExp(String.raw`(?:^|\s)${NUM}(?:${w})${after}`, "iu"),
    caps: new RegExp(String.raw`(?:^|\s)(?:${w.toUpperCase().replace(/\\S/g, "\\s")})${after}`, "u"),
    // Bare words that are headings far more often than words of a sentence.
    bare: kind === "references" || kind === "abstract" || kind === "appendix" ? new RegExp(String.raw`(?:^|[.!?]\s+)(?:${w})${after}`, "iu") : null,
  };
});

export type SectionHit = { kind: SectionKind; at: number };

/** Every heading found in a text, in reading order (`at` = where it starts). */
export function sectionHeadings(text: string): SectionHit[] {
  const hits: SectionHit[] = [];
  for (const r of RULES) {
    for (const re of [r.numbered, r.caps, r.bare]) {
      if (!re) continue;
      const g = new RegExp(re.source, re.flags + "g");
      for (const m of text.matchAll(g)) hits.push({ kind: r.kind, at: m.index ?? 0 });
    }
  }
  return hits.sort((a, b) => a.at - b.at).filter((h, i, all) => i === 0 || all[i - 1]!.kind !== h.kind || h.at - all[i - 1]!.at > 24); // one heading found by two of the rules is one heading
}

/**
 * The section a passage belongs to: that of the last heading in it, else the section the previous passage was in (`carry`; null at the
 * start). A page that begins before any heading was seen is null.
 */
export function sectionOf(text: string, carry: SectionKind | null): SectionKind | null {
  const hits = sectionHeadings(text);
  return hits.length > 0 ? hits[hits.length - 1]!.kind : carry;
}

/** A question about the reference list itself (so those passages are not held back). */
export const ASKS_REFERENCES = /\b(?:references?|bibliograph\w*|cites?|cited|citations?|who\s+wrote|authors?\s+of\s+the\s+references)\b/i;
