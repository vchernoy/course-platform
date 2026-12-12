/**
 * Glossary terms marked automatically (lib/glossary.ts): the first time a term of the course's
 * glossary appears in a lesson page's text, it becomes `<Term of="…">` (a tap shows its Russian
 * card). Later mentions on the page stay plain, and so does a term already marked by hand.
 *
 * Left alone: headings, links, code, math, Russian/English notes (:ru, :::ru, :en, :::en) and
 * components other than callouts and details, and parts of hyphenated words ("long-term"). A term
 * with `auto: false` is marked only by hand; `auto: [names]` limits which of its names are found.
 * Names match whole words, ignoring case (abbreviations in capitals, like ETF or IRA, match in
 * capitals only), with a plural ending ("ETFs", "bonds") and any dash or spacing.
 */
import { findTerm, type Glossary, type GlossaryTerm } from "@/lib/glossary";

type Node = {
  type: string;
  name?: string | null;
  value?: string;
  children?: Node[];
  attributes?: { type: string; name?: string; value?: unknown }[];
};

const SKIP_TYPES = new Set(["heading", "link", "linkReference", "inlineCode", "code", "math", "inlineMath", "html", "definition", "image", "imageReference"]);
/** Components whose children are ordinary lesson text. */
const TEXT_COMPONENTS = new Set(["Callout", "Details"]);
const DASHES = "-‐-―−";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** One name as a pattern: any dash for a dash, any spacing for a space. */
function namePattern(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((w) => w.split(new RegExp(`[${DASHES}]`)).map(escapeRe).join(`[${DASHES}]`))
    .join("\\s+");
}

const isAbbreviation = (name: string) => /^[A-Z0-9&/]{2,}$/.test(name) && /[A-Z]/.test(name);

/** Whole words, and not part of a hyphenated word: "term" isn't found in "long-term", nor "interest" in "high-interest". */
const BEFORE = `(?<![\\p{L}\\p{N}])(?<![\\p{L}\\p{N}][${DASHES}])`;
const AFTER = `(?![\\p{L}\\p{N}])(?![${DASHES}][\\p{L}\\p{N}])`;

/** One name, tried at one place of the text: `rank` keeps the longest-first order of all names. */
type Candidate = { base: string; endings: readonly string[]; rank: number };

/**
 * Names are found word by word: each word that can start a name (BEFORE) looks up the names whose
 * first word it is, and tries only those, longest first. One alternation of every name would be
 * tried at every place of the text, which with a large glossary takes seconds per lesson.
 */
type Matcher = {
  words: RegExp;
  byFirstWord: Map<string, Candidate[]>;
  /** Names that don't start with a letter or digit (rare), as one alternation. */
  other: RegExp | null;
  caseSensitive: Set<string>;
};

const firstWordKey = (s: string): string | null => s.match(/^[\p{L}\p{N}]+/u)?.[0].toLowerCase() ?? null;

/** The first-word keys a word of the text can stand for: itself, or a plural of a one-word name. */
function wordKeys(word: string): string[] {
  const w = word.toLowerCase();
  const out = [w];
  if (w.endsWith("ies")) out.push(`${w.slice(0, -3)}y`);
  if (w.endsWith("es")) out.push(w.slice(0, -2));
  if (w.endsWith("s")) out.push(w.slice(0, -1));
  return out;
}

function matcherFor(glossary: Glossary): Matcher | null {
  const auto = glossary.terms.filter((t) => t.auto !== false);
  const names = auto.flatMap((t) => (t.auto === false ? [] : t.auto ?? [t.en, ...t.also]));
  if (!names.length) return null;
  // Longest first, so "exchange-traded fund" wins over "exchange" at the same place.
  const sorted = [...new Set(names)].sort((a, b) => b.length - a.length);
  // Plurals: "ETFs", "bonds", "taxes", and consonant + y → "ies" ("securities", "equities"). A
  // possessive stays outside the match: "stock's" marks "stock".
  const pattern = (n: string) => (/[^aeiou]y$/i.test(n) ? `${namePattern(n.slice(0, -1))}(?:y|ies)` : `${namePattern(n)}(?:s|es)?`);
  const byFirstWord = new Map<string, Candidate[]>();
  const other: string[] = [];
  sorted.forEach((n, rank) => {
    const key = firstWordKey(n.trim());
    if (!key) return void other.push(pattern(n));
    const list = byFirstWord.get(key) ?? [];
    const y = /[^aeiou]y$/i.test(n);
    list.push({ base: (y ? n.slice(0, -1) : n).trim().replace(/\s+/g, " "), endings: y ? ["y", "ies"] : ["s", "es", ""], rank });
    byFirstWord.set(key, list);
  });
  return {
    words: /[\p{L}\p{N}]+/gu,
    byFirstWord,
    other: other.length ? new RegExp(`${BEFORE}(?:${other.join("|")})${AFTER}`, "giu") : null,
    caseSensitive: new Set(sorted.filter(isAbbreviation)),
  };
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DASH = new RegExp(`[${DASHES}]`);

/** Whether a name may start at `i`: not inside a word, nor right after a word and a dash (BEFORE). */
function mayStartAt(value: string, i: number): boolean {
  if (i === 0) return true;
  // A surrogate pair is two code units: look at the whole character before `i`.
  const prev = String.fromCodePoint(value.codePointAt(i - 1 > 0 && /[\uDC00-\uDFFF]/.test(value[i - 1]!) ? i - 2 : i - 1)!);
  if (LETTER_OR_DIGIT.test(prev)) return false;
  if (!DASH.test(prev) || i - prev.length === 0) return true;
  const j = i - prev.length;
  const before = String.fromCodePoint(value.codePointAt(j - 1 > 0 && /[\uDC00-\uDFFF]/.test(value[j - 1]!) ? j - 2 : j - 1)!);
  return !LETTER_OR_DIGIT.test(before);
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
const isDash = (ch: string | undefined) => ch !== undefined && DASH.test(ch);
const sameLetter = (a: string | undefined, b: string) => a !== undefined && (a === b || a.toLowerCase() === b.toLowerCase());

/**
 * Where `c` ends when it starts at `i`, or -1: the same as its pattern (namePattern, then a plural
 * ending, then AFTER) without compiling a regular expression per name. Letters ignore case, a space
 * is any spacing, a dash any dash; endings are tried in the pattern's order.
 */
function candidateEnd(value: string, i: number, c: Candidate): number {
  let j = i;
  for (const ch of c.base) {
    if (ch === " ") {
      if (!isSpace(value[j])) return -1;
      while (isSpace(value[j])) j++;
    } else if (isDash(ch)) {
      if (!isDash(value[j])) return -1;
      j++;
    } else {
      // `ch` is one code point; the text is read by UTF-16 code unit, so compare unit by unit
      // (a character outside the BMP, such as 𝛽, is two).
      for (let u = 0; u < ch.length; u++) if (!sameLetter(value[j++], ch[u]!)) return -1;
    }
  }
  for (const ending of c.endings) {
    let k = j;
    let ok = true;
    for (let u = 0; u < ending.length; u++) if (!sameLetter(value[k++], ending[u]!)) ok = false;
    if (ok && endsWord(value, k)) return k;
  }
  return -1;
}

/** AFTER: no letter or digit next, nor a dash and then a letter or digit. */
function endsWord(value: string, k: number): boolean {
  const next = value.codePointAt(k);
  if (next === undefined) return true;
  const ch = String.fromCodePoint(next);
  if (LETTER_OR_DIGIT.test(ch)) return false;
  if (!isDash(ch)) return true;
  const after = value.codePointAt(k + ch.length);
  return after === undefined || !LETTER_OR_DIGIT.test(String.fromCodePoint(after));
}

/** The candidates for a word of the text, longest name first. */
function candidatesFor(matcher: Matcher, word: string): Candidate[] {
  let out: Candidate[] | null = null;
  let merged = false;
  for (const k of wordKeys(word)) {
    const list = matcher.byFirstWord.get(k);
    if (!list) continue;
    if (!out) out = list;
    else {
      out = [...new Set([...out, ...list])];
      merged = true;
    }
  }
  if (merged) out!.sort((a, b) => a.rank - b.rank);
  return out ?? [];
}

/** The next name in `value` at or after `from`: the leftmost, and at one place the longest. */
function nextName(matcher: Matcher, value: string, from: number): { index: number; text: string } | null {
  let found: { index: number; text: string } | null = null;
  // Names that don't start with a letter ("$100 rule") first: the word scan then stops at that
  // match, so a page repeating such a name isn't rescanned to its end on every mention.
  let other: RegExpExecArray | null = null;
  if (matcher.other) {
    matcher.other.lastIndex = from;
    other = matcher.other.exec(value);
  }
  matcher.words.lastIndex = from;
  for (let w = matcher.words.exec(value); w; w = matcher.words.exec(value)) {
    if (other && w.index > other.index) break;
    const candidates = candidatesFor(matcher, w[0]);
    if (!candidates.length || !mayStartAt(value, w.index)) continue;
    for (const c of candidates) {
      const end = candidateEnd(value, w.index, c);
      if (end >= 0) {
        found = { index: w.index, text: value.slice(w.index, end) };
        break;
      }
    }
    if (found) break;
  }
  const m = other;
  if (m && (!found || m.index < found.index || (m.index === found.index && m[0].length > found.text.length))) found = { index: m.index, text: m[0] };
  return found;
}

/** The term a match stands for, or none when an abbreviation matched in the wrong case ("abs" for ABS). */
function termOf(glossary: Glossary, matcher: Matcher, text: string): GlossaryTerm | undefined {
  const term = findTerm(glossary, text);
  if (!term) return undefined;
  // An abbreviation (ETF, ABS) counts only in capitals, with an optional lowercase plural (ETFs).
  const bare = text.replace(/(?:s|es)$/, "");
  for (const abbr of matcher.caseSensitive) {
    const lower = abbr.toLowerCase();
    if (lower === text.toLowerCase()) return text === abbr ? term : undefined;
    if (lower === bare.toLowerCase()) return bare === abbr ? term : undefined;
  }
  return term;
}

function textOf(node: Node): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function termElement(term: GlossaryTerm, shown: string): Node {
  return {
    type: "mdxJsxTextElement",
    name: "Term",
    attributes: [{ type: "mdxJsxAttribute", name: "of", value: term.en }],
    children: [{ type: "text", value: shown }],
  };
}

/** Remark plugin: mark the first mention of each glossary term on the page. */
export function remarkGlossaryTerms(glossary: Glossary) {
  const matcher = matcherFor(glossary);
  return () => (tree: Node) => {
    if (!matcher) return;
    const used = new Set<string>();

    // Terms marked by hand count as used, wherever they are on the page.
    const collect = (node: Node) => {
      if ((node.type === "mdxJsxTextElement" || node.type === "mdxJsxFlowElement") && node.name === "Term") {
        const of = node.attributes?.find((a) => a.type === "mdxJsxAttribute" && a.name === "of")?.value;
        const t = findTerm(glossary, typeof of === "string" ? of : textOf(node));
        if (t) used.add(t.en);
        return;
      }
      node.children?.forEach(collect);
    };
    collect(tree);

    const walk = (node: Node) => {
      if (!node.children) return;
      const out: Node[] = [];
      for (const child of node.children) {
        if (child.type === "text" && child.value) {
          out.push(...splitText(child.value));
          continue;
        }
        if (SKIP_TYPES.has(child.type)) {
          out.push(child);
          continue;
        }
        if (child.type === "containerDirective" || child.type === "leafDirective" || child.type === "textDirective") {
          // Russian and English notes are hidden by default: a term marked there would leave the
          // visible mention unmarked.
          if (child.name !== "ru" && child.name !== "en") walk(child);
          out.push(child);
          continue;
        }
        if (child.type === "mdxJsxTextElement" || child.type === "mdxJsxFlowElement") {
          if (child.name && TEXT_COMPONENTS.has(child.name)) walk(child);
          out.push(child);
          continue;
        }
        walk(child);
        out.push(child);
      }
      node.children = out;
    };

    // Once every term is marked, the rest of the page is left as it is. Every term counts, not only
    // the automatic ones: a plural of an automatic name can stand for another term ("securities").
    let unmarked = glossary.terms.filter((t) => !used.has(t.en)).length;
    const splitText = (value: string): Node[] => {
      if (!unmarked) return [{ type: "text", value }];
      const parts: Node[] = [];
      let last = 0;
      for (let m = nextName(matcher, value, 0); m; m = unmarked ? nextName(matcher, value, m.index + m.text.length) : null) {
        const term = termOf(glossary, matcher, m.text);
        if (!term || used.has(term.en)) continue;
        used.add(term.en);
        unmarked--;
        if (m.index > last) parts.push({ type: "text", value: value.slice(last, m.index) });
        parts.push(termElement(term, m.text));
        last = m.index + m.text.length;
      }
      if (!parts.length) return [{ type: "text", value }];
      if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
      return parts;
    };

    walk(tree);
  };
}
