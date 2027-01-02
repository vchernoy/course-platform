/**
 * A course's glossary: English terms with Russian equivalents and short explanations, in
 * `content/offerings/<slug>/glossary.yaml`. Lessons mark a term with `<Term>ETF</Term>` (the
 * reader taps it to see the explanation) and list them all with `<Glossary />`. See
 * docs/mdx-authoring.md, "Glossary".
 *
 *   terms:
 *     - en: exchange-traded fund       # the main English name
 *       also: [ETF]                    # other names and abbreviations (optional)
 *       ru: биржевой инвестиционный фонд
 *       note: Фонд, который торгуется на бирже как акция; внутри сразу много компаний.  # optional
 *       section: Funds                 # heading in <Glossary /> (optional)
 *       lesson: lesson-03-funds        # the lesson that explains it (optional)
 *       auto: false                    # only with <Term>, not found in the text by itself (optional);
 *                                      # or a list: only these names are found by themselves, e.g. [stock]
 *
 * The first mention of each term on a lesson page is marked automatically (lib/mdx-glossary-auto.ts).
 */
import fs from "fs";
import path from "path";
import { offeringDir, readContentFile } from "@/lib/content-roots";
import { parseYaml } from "@/lib/parse-yaml";
import { assertSafeSlug, isSafeSlug } from "@/lib/slug";

export type GlossaryTerm = {
  en: string;
  also: string[];
  ru: string;
  note?: string;
  section?: string;
  lesson?: string;
  /**
   * Which names are found in the text automatically (lib/mdx-glossary-auto.ts): all (default),
   * none (false: only by hand with <Term>), or the listed ones.
   */
  auto?: false | string[];
};

export type Glossary = { terms: GlossaryTerm[] };

export const EMPTY_GLOSSARY: Glossary = { terms: [] };

const MAX_TERMS = 2000;

function text(v: unknown, where: string, max: number, required: boolean): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new Error(`glossary.yaml: ${where} is required`);
    return undefined;
  }
  if (typeof v !== "string" && typeof v !== "number") throw new Error(`glossary.yaml: ${where} must be text`);
  const s = String(v).replace(/\s+/g, " ").trim();
  if (!s) {
    if (required) throw new Error(`glossary.yaml: ${where} is required`);
    return undefined;
  }
  if (s.length > max) throw new Error(`glossary.yaml: ${where} is longer than ${max} characters`);
  return s;
}

/** How a term is looked up: case, spacing, dashes and quotes don't matter. */
export function termKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‐-―−]/g, "-")
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateGlossaryContent(raw: unknown): Glossary {
  if (raw === null || raw === undefined) return { terms: [] };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("glossary.yaml: root must be a mapping with terms:");
  const list = (raw as { terms?: unknown }).terms;
  if (list === undefined || list === null) return { terms: [] };
  if (!Array.isArray(list)) throw new Error("glossary.yaml: terms must be a list");
  if (list.length > MAX_TERMS) throw new Error(`glossary.yaml: at most ${MAX_TERMS} terms`);
  const seen = new Map<string, string>();
  const terms = list.map((t, i): GlossaryTerm => {
    const w = `terms[${i}]`;
    if (!t || typeof t !== "object" || Array.isArray(t)) throw new Error(`glossary.yaml: ${w} must be a mapping (en, ru, …)`);
    const r = t as Record<string, unknown>;
    const en = text(r.en, `${w}.en`, 120, true)!;
    const alsoRaw = r.also === undefined || r.also === null ? [] : Array.isArray(r.also) ? r.also : [r.also];
    const also = alsoRaw.map((a, j) => text(a, `${w}.also[${j}]`, 120, true)!);
    const out: GlossaryTerm = { en, also, ru: text(r.ru, `${w}.ru`, 300, true)! };
    const note = text(r.note, `${w}.note`, 1000, false);
    const section = text(r.section, `${w}.section`, 80, false);
    if (note) out.note = note;
    if (section) out.section = section;
    if (r.lesson !== undefined && r.lesson !== null) {
      if (typeof r.lesson !== "string" || !isSafeSlug(r.lesson.trim())) throw new Error(`glossary.yaml: ${w}.lesson must be a lesson slug`);
      out.lesson = r.lesson.trim();
    }
    if (r.auto !== undefined && r.auto !== null) {
      if (r.auto === false) out.auto = false;
      else if (Array.isArray(r.auto)) {
        const own = new Set([en, ...also].map(termKey));
        out.auto = r.auto.map((a, j) => {
          const name = text(a, `${w}.auto[${j}]`, 120, true)!;
          if (!own.has(termKey(name))) throw new Error(`glossary.yaml: ${w}.auto[${j}] "${name}" must be one of this term's names (en or also)`);
          return name;
        });
      } else if (r.auto !== true) throw new Error(`glossary.yaml: ${w}.auto must be true, false or a list of this term's names`);
    }
    for (const name of [en, ...also]) {
      const k = termKey(name);
      const prev = seen.get(k);
      if (prev !== undefined) throw new Error(`glossary.yaml: "${name}" (${w}) is already used by ${prev}`);
      seen.set(k, w);
    }
    return out;
  });
  return { terms };
}

/** Every name of every term by its key (termKey), built once per glossary object. */
const termIndexes = new WeakMap<Glossary, Map<string, GlossaryTerm>>();
function termIndex(glossary: Glossary): Map<string, GlossaryTerm> {
  let index = termIndexes.get(glossary);
  if (!index) {
    index = new Map();
    // File order; the first term with a name wins (validated glossaries have no duplicates).
    for (const t of glossary.terms) for (const n of [t.en, ...t.also]) if (!index.has(termKey(n))) index.set(termKey(n), t);
    termIndexes.set(glossary, index);
  }
  return index;
}

/** The term a lesson's text refers to: its name or another name, or the plural of one ("stocks", "ETFs"). */
export function findTerm(glossary: Glossary, name: string): GlossaryTerm | undefined {
  const k = termKey(name);
  if (!k) return undefined;
  const candidates = [k];
  if (k.endsWith("ies")) candidates.push(`${k.slice(0, -3)}y`);
  if (k.endsWith("es")) candidates.push(k.slice(0, -2));
  if (k.endsWith("s")) candidates.push(k.slice(0, -1));
  const index = termIndex(glossary);
  for (const c of candidates) {
    const hit = index.get(c);
    if (hit) return hit;
  }
  return undefined;
}

/** Sections in the order they first appear, terms in file order (terms without a section come first). */
export function glossarySections(glossary: Glossary, only?: string): { section: string | null; terms: GlossaryTerm[] }[] {
  const order: (string | null)[] = [];
  const by = new Map<string | null, GlossaryTerm[]>();
  for (const t of glossary.terms) {
    const s = t.section ?? null;
    if (only !== undefined && termKey(s ?? "") !== termKey(only)) continue;
    if (!by.has(s)) {
      by.set(s, []);
      order.push(s);
    }
    by.get(s)!.push(t);
  }
  order.sort((a, b) => (a === null ? -1 : b === null ? 1 : 0));
  return order.map((section) => ({ section, terms: by.get(section)! }));
}

/** The course's glossary.yaml, or an empty one when there is none. */
export function loadOfferingGlossary(offeringSlug: string): Glossary {
  assertSafeSlug("offeringSlug", offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!dir) return EMPTY_GLOSSARY;
  const file = path.join(/*turbopackIgnore: true*/ dir, "glossary.yaml");
  if (!fs.existsSync(/*turbopackIgnore: true*/ file)) return EMPTY_GLOSSARY;
  return validateGlossaryContent(parseYaml(readContentFile(file)));
}
