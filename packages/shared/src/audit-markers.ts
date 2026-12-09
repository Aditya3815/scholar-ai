/**
 * Citation Audit, the browser's first step (design 5.2): which reference a marker in a paragraph points at. Pure text work, no network, run in the page on the draft the person pasted;
 * nothing here is sent anywhere. A marker is only ever resolved to entries of the list the person pasted, never guessed from outside it.
 *
 * Forms read: numbered ([3], [3-5], [2, 7]); author-year in brackets ((Sharma et al., 2021a), (Sharma and Rao, 2019; Rao, 2019), (see Rao, 2019, p. 4)); and narrative
 * (Sharma et al. (2021), Sharma and Rao (2019), as shown by Rao (2019a), Rao's (2019)). "In 2021, Sharma reported" is not a citation: the year is not in brackets after the name.
 */

export type RefEntry = { key: string; text: string; number: number | null; firstAuthor: string | null; year: string | null };
export type Marker = { start: number; end: number; /** RefEntry.key of every entry the marker points at; all the candidates when `ambiguous`. */ refs: string[]; ambiguous: boolean; unmatched: boolean };

const SN = String.raw`\p{Lu}[\p{L}'’\-]+`;
const YEAR = String.raw`((?:19|20)\d{2})([a-z])?`;
const ascii = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

// ---- The reference list -------------------------------------------------------------------------------------------------------------------------------------------------

const NUMBERED_START = /^\s*(?:\[(\d{1,4})\]|(\d{1,3})[.)])\s+(?=\S)/;
const AUTHOR_START = /^[\p{L}'’\- ]{2,40},\s*\p{Lu}\./u;
const YEAR_IN_TEXT = /\b((?:19|20)\d{2})([a-z])?\b/;

function firstAuthorOf(text: string): string | null {
  const ieee = /^(?:\p{Lu}\.\s*)+([\p{L}'’\-]+(?:\s[\p{L}'’\-]+)?),/u.exec(text);
  if (ieee) return ieee[1]!.trim();
  const apa = /^([\p{L}'’\- ]+?),\s*\p{Lu}/u.exec(text);
  return apa ? apa[1]!.trim() : null;
}

export function parseReferenceList(text: string): RefEntry[] {
  const lines = text.split(/\r?\n/);
  const raw: { number: number | null; text: string }[] = [];
  const firstLine = lines.find((l) => l.trim());
  const numbered = firstLine !== undefined && NUMBERED_START.test(firstLine);
  let cur: { number: number | null; text: string } | null = null;
  const close = () => {
    if (cur) raw.push(cur);
    cur = null;
  };
  for (const line of lines) {
    if (!line.trim()) {
      close();
      continue;
    }
    if (numbered) {
      const m = NUMBERED_START.exec(line);
      if (m) {
        close();
        cur = { number: Number(m[1] ?? m[2]), text: line.slice(m[0].length).trim() };
      } else if (cur) (cur as { text: string }).text += ` ${line.trim()}`;
      else cur = { number: null, text: line.trim() };
      continue;
    }
    const indented = /^\s/.test(line);
    const startsEntry = !cur || (!indented && AUTHOR_START.test(line.trim()) && YEAR_IN_TEXT.test((cur as { text: string }).text));
    if (startsEntry) {
      close();
      cur = { number: null, text: line.trim() };
    } else (cur as { text: string }).text += ` ${line.trim()}`;
  }
  close();

  const seen = new Map<string, number>();
  return raw.map((r) => {
    const ym = YEAR_IN_TEXT.exec(r.text);
    const year = ym ? `${ym[1]}${ym[2] ?? ""}` : null;
    const firstAuthor = firstAuthorOf(r.text);
    let key: string;
    if (r.number !== null) key = String(r.number);
    else {
      const base = `${ascii(firstAuthor ?? "ref").replace(/[^a-z0-9]/g, "")}${year ?? ""}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      key = n === 1 ? base : `${base}-${n}`;
    }
    return { key, text: r.text, number: r.number, firstAuthor, year };
  });
}

// ---- Markers -------------------------------------------------------------------------------------------------------------------------------------------------------------

const MAX_RANGE = 60;

type Cite = { surname: string; second: string | null; year: string; letter: string | null; strong: boolean };

function matchCite(c: Cite, refs: readonly RefEntry[]): { keys: string[]; ambiguous: boolean; unmatched: boolean } {
  const sn = ascii(c.surname);
  let hit = refs.filter((e) => {
    if (!e.firstAuthor || !e.year) return false;
    const fa = ascii(e.firstAuthor);
    return (fa === sn || fa.endsWith(` ${sn}`)) && e.year.startsWith(c.year);
  });
  if (c.letter) hit = hit.filter((e) => e.year === `${c.year}${c.letter}`);
  if (c.second) {
    const second = ascii(c.second);
    // the author part is the text before the year
    hit = hit.filter((e) => ascii(e.text.slice(0, e.text.search(YEAR_IN_TEXT) >= 0 ? e.text.search(YEAR_IN_TEXT) : undefined)).includes(second));
  }
  return { keys: hit.map((e) => e.key), ambiguous: hit.length > 1, unmatched: hit.length === 0 };
}

const NUMERIC = /\[\s*(\d{1,4}(?:\s*[–—-]\s*\d{1,4})?(?:\s*,\s*\d{1,4}(?:\s*[–—-]\s*\d{1,4})?)*)\s*\]/g;
const PAREN = /\(([^()]*)\)/g;
const PART = new RegExp(String.raw`(?:^|[\s,])(${SN})(?:\s+et\s+al\.?|\s+(?:and|&)\s+(${SN}))?\s*,?\s*${YEAR}(?![\p{L}\d])`, "u");
const NARRATIVE = new RegExp(String.raw`(${SN})(?:(\s+et\s+al\.?)|\s+(?:and|&)\s+(${SN}))?\s*\(${YEAR}\)`, "gu");

export function findMarkers(paragraph: string, refs: readonly RefEntry[]): Marker[] {
  const out: Marker[] = [];
  const byNumber = new Map<number, string>();
  for (const e of refs) if (e.number !== null) byNumber.set(e.number, e.key);

  for (const m of paragraph.matchAll(NUMERIC)) {
    const wanted: number[] = [];
    let bad = false;
    for (const piece of m[1]!.split(",")) {
      const range = /^\s*(\d+)\s*[–—-]\s*(\d+)\s*$/.exec(piece);
      if (range) {
        const a = Number(range[1]);
        const b = Number(range[2]);
        if (a > b || b - a > MAX_RANGE) bad = true;
        else for (let n = a; n <= b; n++) wanted.push(n);
      } else wanted.push(Number(piece));
    }
    const refsOut: string[] = [];
    let unmatched = bad;
    for (const n of wanted) {
      const k = byNumber.get(n);
      if (k === undefined) unmatched = true;
      else if (!refsOut.includes(k)) refsOut.push(k);
    }
    out.push({ start: m.index!, end: m.index! + m[0].length, refs: refsOut, ambiguous: false, unmatched });
  }

  for (const p of paragraph.matchAll(PAREN)) {
    const cites: Cite[] = [];
    for (const part of p[1]!.split(";")) {
      const m = PART.exec(part);
      if (m) cites.push({ surname: m[1]!, second: m[2] ?? null, year: m[3]!, letter: m[4] ?? null, strong: true });
    }
    if (cites.length) out.push(resolve(p.index!, p.index! + p[0].length, cites, refs));
  }

  for (const n of paragraph.matchAll(NARRATIVE)) {
    const surname = n[1]!.replace(/['’]s$/, "");
    const cite: Cite = { surname, second: n[3] ?? null, year: n[4]!, letter: n[5] ?? null, strong: Boolean(n[2] || n[3]) };
    const marker = resolve(n.index!, n.index! + n[0].length, [cite], refs);
    // "However (2021)" cannot be told from "Verma (2021)": a lone capitalised word with no entry is not reported; "Verma et al. (2021)" and "Verma and Rao (2021)" are
    if (marker.unmatched && !cite.strong) continue;
    out.push(marker);
  }
  return out.sort((a, b) => a.start - b.start);
}

function resolve(start: number, end: number, cites: Cite[], refs: readonly RefEntry[]): Marker {
  const keys: string[] = [];
  let ambiguous = false;
  let unmatched = false;
  for (const c of cites) {
    const r = matchCite(c, refs);
    ambiguous ||= r.ambiguous;
    unmatched ||= r.unmatched;
    for (const k of r.keys) if (!keys.includes(k)) keys.push(k);
  }
  return { start, end, refs: keys, ambiguous, unmatched };
}
