import type { AuditResult, AuditVerdict, CannotCheckReason, EvidenceKind } from "@scholar/shared";
import type { CombineLine } from "../../lib/audit-api";
import type { AuditInputError, AuditStop } from "../../lib/audit-run";

/**
 * Every word of the Citation Audit page, in one place, in the exact wording of the design (5.3, 5.4): the page's language here follows the spec (Hinglish), which differs from the rest of the app.
 * Changing the language later is a change to this file only.
 */

export const PAGE = {
  eyebrow: "Citation Audit",
  title: "Kya yeh paper sach mein wahi kehta hai jo aapne likha?",
  sub: "Apna paragraph aur reference list paste kijiye. Har citation ke liye paper ka text padha jaata hai, aur batata hai ki woh aapke sentence ko support karta hai ya nahi. Jahan pakka nahi hota, wahan “check nahi ho paaya” likha aata hai.",
  paragraphLabel: "Aapka paragraph",
  paragraphHint: "Citations ke saath, jaise [3] ya (Sharma et al., 2021).",
  referencesLabel: "Reference list",
  referencesHint: "Har reference alag line mein.",
  run: "Jaanch shuru karo",
  stop: "Rokiye",
  again: "Naya audit",
  example: "Example dekhiye",
  clear: "Saaf karo",
  checking: "jaanch chal rahi hai",
  progress: (done: number, total: number) => `jaanch chal rahi hai (${done}/${total})`,
  privacy: "Aapka paragraph server par store nahi hota. Sirf jaanch ke dauraan bheja jaata hai, aur browser mein sirf verdict ki yaad rakhi jaati hai.",
  gateClosed: "Citation Audit abhi band hai: iski sahi-pan ki jaanch poori nahi hui, isliye koi verdict nahi dikhaya ja raha.",
  claimLabel: "Aapka sentence",
  chooseReference: "Sahi reference chuniye",
  chooseOver: "Check karo",
  overCap: (cap: number) => `Ek audit mein ${cap} citations tak jaanch hoti hai. Baaki ke liye “Check karo” dabaiye.`,
  overCapItem: "Is audit ki seema ke baad: abhi check nahi hua.",
  unresolvedItem: "Yeh marker kisi ek reference se nahi mila.",
} as const;

export const VERDICT: Record<AuditVerdict, string> = {
  support: "Support karta hai",
  overstated: "Aapne paper se zyaada kaha hai",
  ulta: "Paper ka result ulta hai",
  nahi_mila: "Nahi mila",
  cannot_check: "Check nahi ho paaya",
};
export const RETRACTED_SUPPORT = "Support karta hai, lekin yeh paper retracted hai";

export const EVIDENCE: Record<EvidenceKind, string> = {
  full_text: "Poora text padha gaya",
  abstract: "Sirf abstract padha gaya",
  unresolved: "Reference resolve nahi hua",
};
export const INCOMPLETE_TEXT = "adhura text";

/** "Nahi mila", by how much was read (design 5.3). "Paper ke poore text mein yeh baat nahi mili" is not here and is drawn only where the server said it may be (`fullTextAbsentAllowed`). */
export const notFoundLine = (r: AuditResult, fullTextAbsentAllowed: boolean): string => {
  if (r.evidence === "abstract") return "Abstract mein nahi mili (poora paper nahi padha gaya)";
  if (r.evidence === "full_text" && fullTextAbsentAllowed && r.extractionComplete && r.semanticUsed) return "Paper ke poore text mein yeh baat nahi mili";
  return `Dekhe gaye ${r.n} passages mein nahi mili (paper ke poore text mein se chune gaye)`;
};

export const REASON: Record<CannotCheckReason, string> = {
  check_failed: "Jaanch fail hui",
  weak_evidence: "Saboot pakka nahi",
  allowance: "Aaj ka allowance khatam",
  ceiling: "Aaj ka allowance khatam",
  reference: "Reference nahi mila",
  figure_table: "Yeh baat figure ya table par tiki lagti hai",
  pending_too_long: "Paper padhne mein zyaada samay lag raha hai",
};

export const COMBINED: Record<CombineLine, string> = {
  together_support: "Yeh papers milkar is sentence ko support karte hain",
  together_not_full: "Yeh papers milkar bhi poora support nahi karte",
  some_unchecked: "Kuch citations check nahi ho paaye, isliye milkar ka verdict nahi diya ja sakta",
};

export const SENTENCE = { paper: "Paper kehta hai", draft: "Aapne likha", passages: "Jin lines par verdict tika hai" };
export const LICENSE = (l: string | null) => (l ? `License: ${l}` : "License: publisher licence / pata nahi");

export const FLAG = {
  button: "Yeh verdict galat hai",
  ask: "Kya galat laga?",
  categories: {
    says_support_but_wrong: "Support kaha, par paper yeh nahi kehta",
    says_not_found_but_it_is_there: "Nahi mila kaha, par paper mein hai",
    wrong_sentence: "Galat line dikhayi gayi",
    wrong_paper: "Galat paper utha",
    other: "Kuch aur",
  },
  textBox: "Mera sentence aur neeche ka note bhi bhejo (nahi tick kiya to sirf verdict aur paper ki pehchaan jaayegi)",
  note: "Note (optional)",
  send: "Bhejo",
  cancel: "Rehne do",
  sent: "Dhanyavaad. Yeh review ke liye chala gaya.",
  failed: "Report nahi ja saki. Thodi der baad dobara koshish kijiye.",
} as const;

export const inputError = (e: AuditInputError): string =>
  ({
    empty: "Paragraph aur reference list dono chahiye.",
    too_long: "Paragraph bahut lamba hai. Ek baar mein 8,000 akshar tak.",
    no_references: "Reference list mein koi reference nahi mila.",
    no_markers: "Paragraph mein koi citation marker nahi mila (jaise [3] ya (Sharma et al., 2021)).",
    too_many_markers: "Ek baar mein 60 se zyaada citations nahi. Paragraph ko chhote hisson mein baant dijiye.",
  })[e.why];

export const stopMessage = (e: AuditStop): string =>
  ({
    signin: "Citation Audit ke liye sign in karna hoga.",
    ack: "Pehle privacy note padhkar maaniye (Settings mein), phir dobara koshish kijiye.",
    off: "Citation Audit abhi aapke account ke liye chalu nahi hai.",
    gate: PAGE.gateClosed,
    claims_failed: "Paragraph ko sentences mein todna fail hua. Dobara koshish kijiye.",
  })[e.why];

export const EXAMPLE_PARAGRAPH = "Deep learning has transformed image recognition [1]. Larger models always generalise better to unseen data [2].";
export const EXAMPLE_REFERENCES = `[1] LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521, 436–444.
[2] Zhang, C., Bengio, S., Hardt, M., Recht, B., & Vinyals, O. (2017). Understanding deep learning requires rethinking generalization. ICLR.`;

export const SHARE = {
  button: "Report share karein",
  warn: "Is report mein aapka draft text hai. Link wala koi bhi ise padh sakta hai.",
  limits: "Papers ki lines license ke hisaab se chhoti ki jaati hain: CC BY ya CC0 par 2 sentences, baaki par 1 sentence (40 shabd tak) aur DOI.",
  expires: (date: string) => `Link ${date} tak chalega. Aap ise kabhi bhi band kar sakte hain.`,
  make: "Link banao",
  cancel: "Rehne do",
  ready: "Link taiyaar hai",
  linkLabel: "Report ka link",
  copy: "Copy karo",
  copied: "Copy ho gaya",
  end: "Link band karo",
  ended: "Link band ho gaya. Report ab nahi khulegi.",
  failed: "Report share nahi ho paayi. Thodi der baad dobara koshish kijiye.",
  limit: "20 links pehle se khule hain. Pehle koi link band kijiye.",
  creating: "Link ban raha hai",
} as const;

export const SHARED = {
  eyebrow: "Citation Audit report",
  title: "Kya yeh papers sach mein wahi kehte hain jo likha gaya?",
  by: "Yeh report banane wale ne share ki hai. Verdicts Sodhsetu ke judge ne diye the; share ki gayi report ko Sodhsetu alag se dobara verify nahi karta.",
  meta: (date: string, judge: string) => `${date} ko banayi gayi · judge ${judge}`,
  until: (date: string) => `Yeh link ${date} tak chalega.`,
  loading: "Report khul rahi hai",
  missing: "Yeh link kaam nahi karta. Ho sakta hai ise band kar diya gaya ho.",
  expired: "Yeh link ki meyaad khatam ho gayi hai.",
  failed: "Report abhi khul nahi paayi. Thodi der baad dobara koshish kijiye.",
  doi: "Paper kholiye (DOI)",
  own: "Apna audit chalayiye",
  retracted: "Yeh paper retracted hai",
} as const;
