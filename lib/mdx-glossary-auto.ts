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

type Matcher = { re: RegExp; caseSensitive: Set<string> };

function matcherFor(glossary: Glossary): Matcher | null {
  const names = glossary.terms.flatMap((t) => (t.auto === false ? [] : t.auto ?? [t.en, ...t.also]));
  if (!names.length) return null;
  // Longest first, so "exchange-traded fund" wins over "exchange" at the same place.
  const sorted = [...new Set(names)].sort((a, b) => b.length - a.length);
  // Plurals: "ETFs", "bonds", "taxes", and consonant + y → "ies" ("securities", "equities"). A
  // possessive stays outside the match: "stock's" marks "stock".
  const alternatives = sorted.map((n) => (/[^aeiou]y$/i.test(n) ? `${namePattern(n.slice(0, -1))}(?:y|ies)` : `${namePattern(n)}(?:s|es)?`));
  // Whole words, and not part of a hyphenated word: "term" isn't found in "long-term", nor
  // "interest" in "high-interest".
  const before = `(?<![\\p{L}\\p{N}])(?<![\\p{L}\\p{N}][${DASHES}])`;
  const after = `(?![\\p{L}\\p{N}])(?![${DASHES}][\\p{L}\\p{N}])`;
  const re = new RegExp(`${before}(?:${alternatives.join("|")})${after}`, "giu");
  return { re, caseSensitive: new Set(sorted.filter(isAbbreviation)) };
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

    const splitText = (value: string): Node[] => {
      const parts: Node[] = [];
      let last = 0;
      matcher.re.lastIndex = 0;
      for (const m of value.matchAll(matcher.re)) {
        const term = termOf(glossary, matcher, m[0]);
        if (!term || used.has(term.en)) continue;
        used.add(term.en);
        if (m.index > last) parts.push({ type: "text", value: value.slice(last, m.index) });
        parts.push(termElement(term, m[0]));
        last = m.index + m[0].length;
      }
      if (!parts.length) return [{ type: "text", value }];
      if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
      return parts;
    };

    walk(tree);
  };
}
