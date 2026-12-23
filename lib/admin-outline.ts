/**
 * Saving a course's outline from the admin (#19, #113): new lessons and pages, titles, what is
 * hidden, and the order, as one plan for offering.yaml and the page files. Slugs never change: a new
 * one would drop "done" marks and saved calculator values and break links. Nothing is deleted here;
 * hiding takes a page away from students and keeps its text.
 */
import fs from "fs";
import path from "path";
import yaml, { isMap, type Document, type YAMLMap, type YAMLSeq } from "yaml";
import { assertNoCrossSourceLink, offeringDir } from "@/lib/content-roots";
import type { ContentChange, ContentPlan } from "@/lib/drafts/content-changes";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import { stripDuplicateTitleHeading } from "@/lib/mdx-lesson-title";
import { validateOfferingContent, type OfferingMeta } from "@/lib/offerings";
import { outlineChanges, outlineProblem, sameTitle, type OutlineLesson, type OutlinePage } from "@/lib/outline";
import { appendToYamlList, editedYaml, yamlList, yamlText } from "@/lib/yaml-edit";

export const OUTLINE_CHANGED_MSG = "The outline changed since you opened this page, so nothing was saved. Reload the page and make your changes again.";

/** The page's title stands above the text, so the file doesn't repeat it. */
export const STARTER_LESSON_PAGE_MDX = `Write the page here.

{/* Preview shows it as students will see it. Students see nothing until an owner opens the page in the course's outline. */}
`;

export function outlineOf(offering: OfferingMeta): OutlineLesson[] {
  return offering.modules.map((m) => ({
    slug: m.slug,
    title: m.title,
    hidden: Boolean(m.draft),
    ...(m.opensAt ? { opensAt: m.opensAt } : {}),
    ...(m.live ? { live: true } : {}),
    pages: m.lessons.map((l) => ({ slug: l.slug, title: l.title, hidden: Boolean(l.draft), ...(l.opensAt ? { opensAt: l.opensAt } : {}) })),
  }));
}

/** The course's outline and the hash of the offering.yaml it comes from, for the editor. Throws when the course can't be loaded. */
export function loadOutline(offeringSlug: string): { outline: OutlineLesson[]; hash: string; text: string; dir: string } {
  const dir = offeringDir(offeringSlug);
  if (!dir) throw new Error(`Offering not found: ${offeringSlug}`);
  const file = path.join(/*turbopackIgnore: true*/ dir, "offering.yaml");
  assertNoCrossSourceLink(file);
  const text = fs.readFileSync(file, "utf8");
  return { outline: outlineOf(validateOfferingContent(yaml.parse(text))), hash: hashPublishedMdxSource(text), text, dir };
}

type RawRow = Record<string, unknown>;
const slugOf = (row: RawRow) => String(row.slug).trim();

/** A lesson or page of the file as parsed, with the new title and `draft`; other fields as they are. */
function changedRow(raw: RawRow, was: OutlinePage, now: OutlinePage): RawRow {
  const next = { ...raw };
  if (now.title !== was.title) next.title = now.title;
  if (now.hidden !== was.hidden) {
    if (now.hidden) next.draft = true;
    else delete next.draft;
  }
  return next;
}

const newRow = (p: OutlinePage): RawRow => ({ slug: p.slug, title: p.title, ...(p.hidden ? { draft: true } : {}) });

/** The two spellings of an outline: `lessons:` with `pages:`, or `modules:` with `lessons:`. */
const keysOf = (raw: RawRow): [string, string] => ("lessons" in raw ? ["lessons", "pages"] : ["modules", "lessons"]);

/** The change on the parsed file, which the edited text must mean (lib/yaml-edit.ts). */
function changedOffering(raw: RawRow, before: readonly OutlineLesson[], after: readonly OutlineLesson[]): RawRow {
  const [top, inner] = keysOf(raw);
  const find = (rows: unknown, slug: string) => (rows as RawRow[]).find((r) => slugOf(r) === slug)!;
  const rows = after.map((l) => {
    const old = l.isNew ? undefined : before.find((b) => b.slug === l.slug)!;
    if (!old) return { ...newRow(l), [inner]: l.pages.map(newRow) };
    const lesson = find(raw[top], l.slug);
    const pages = l.pages.map((p) => (p.isNew ? newRow(p) : changedRow(find(lesson[inner], p.slug), old.pages.find((b) => b.slug === p.slug)!, p)));
    return { ...changedRow(lesson, old, l), [inner]: pages };
  });
  return { ...raw, [top]: rows };
}

/** The same change on the document's nodes. A node that isn't written plainly stays, and editedYaml refuses. */
function editOutline(doc: Document.Parsed, before: readonly OutlineLesson[], after: readonly OutlineLesson[]): void {
  const [top, inner] = keysOf(doc.toJS() as RawRow);
  const list = yamlList(doc, [top]);
  if (!list) return;

  const change = (node: YAMLMap, was: OutlinePage, now: OutlinePage) => {
    if (now.title !== was.title) node.set("title", now.title);
    if (now.hidden === was.hidden) return;
    if (now.hidden) node.set("draft", true);
    else node.delete("draft");
  };
  /** Puts the entries in the new order, each with its comments, adding the new ones. */
  const arrange = (rows: YAMLSeq, now: readonly OutlinePage[], create: (p: OutlinePage) => RawRow) => {
    const old = [...rows.items];
    const nodeOf = (slug: string) => old.find((n) => yamlText(n, "slug") === slug);
    const kept = now.filter((p) => !p.isNew);
    if (old.length !== kept.length || kept.some((p) => !nodeOf(p.slug))) return;
    rows.items = [];
    for (const p of now) {
      if (p.isNew) appendToYamlList(doc, rows, create(p));
      else rows.items.push(nodeOf(p.slug));
    }
    // A blank line above an entry separates it from the one before; at the top of the list it has none.
    if (old[0] !== rows.items[0]) {
      const first = rows.items[0] as { spaceBefore?: boolean };
      const wasFirst = old[0] as { spaceBefore?: boolean };
      if (first.spaceBefore) [first.spaceBefore, wasFirst.spaceBefore] = [false, true];
    }
  };

  for (const l of after) {
    if (l.isNew) continue;
    const node = list.items.find((n) => yamlText(n, "slug") === l.slug);
    const old = before.find((b) => b.slug === l.slug)!;
    if (!isMap(node)) continue;
    change(node, old, l);
    const pages = node.get(inner) as YAMLSeq | undefined;
    if (!pages || !Array.isArray(pages.items)) continue;
    arrange(pages, l.pages, newRow);
    for (const p of l.pages) {
      const page = pages.items.find((n) => yamlText(n, "slug") === p.slug);
      if (!p.isNew && isMap(page)) change(page, old.pages.find((b) => b.slug === p.slug)!, p);
    }
  }
  const created = new Map(after.map((l) => [l.slug, l]));
  arrange(list, after, (l) => ({ ...newRow(l), [inner]: created.get(l.slug)!.pages.map(newRow) }));
}

/** Pages students can't open now that this change opens (their release dates aside), for the content check. */
export function openedPages(before: readonly OutlineLesson[], after: readonly OutlineLesson[]): { lesson: string; page: string; title: string }[] {
  return after.flatMap((l) =>
    l.pages.flatMap((p) => {
      const old = l.isNew ? undefined : before.find((b) => b.slug === l.slug);
      const was = p.isNew ? undefined : old?.pages.find((b) => b.slug === p.slug);
      if (!old || !was || l.hidden || p.hidden) return [];
      return old.hidden || was.hidden ? [{ lesson: l.slug, page: p.slug, title: p.title }] : [];
    })
  );
}

export type OutlinePlan = Extract<ContentPlan, { ok: true }> & { opened: ReturnType<typeof openedPages>; created: { lesson: string; page: string; title: string }[]; summary: string[] };

/** A title that differs only in spaces is the file's own. */
function withFileTitles(before: readonly OutlineLesson[], sent: readonly OutlineLesson[]): OutlineLesson[] {
  const own = <T extends OutlinePage>(was: OutlinePage | undefined, now: T): T => (was && !now.isNew && sameTitle(was.title, now.title) ? { ...now, title: was.title } : now);
  return sent.map((l) => {
    const old = before.find((b) => b.slug === l.slug);
    return { ...own(old, l), pages: l.pages.map((p) => own(old?.pages.find((b) => b.slug === p.slug), p)) };
  });
}

/** `sent` must come from parseOutline; `hash` says which offering.yaml it was made from. */
export function planOutline(offeringSlug: string, sent: OutlineLesson[], hash: string): OutlinePlan | { ok: false; error: string; changed?: true } {
  try {
    const { outline: before, hash: now, text, dir } = loadOutline(offeringSlug);
    if (hash !== now) return { ok: false, error: OUTLINE_CHANGED_MSG, changed: true };
    const after = withFileTitles(before, sent);
    const problem = outlineProblem(before, after);
    if (problem) return { ok: false, error: problem };
    const summary = outlineChanges(before, after);
    if (!summary.length) return { ok: false, error: "There is nothing to save." };

    // offering.yaml is in every plan, and always changes: of two saves before a deploy, one waits.
    const opened = openedPages(before, after);
    const changes: ContentChange[] = [];
    const created: OutlinePlan["created"] = [];
    const fileOf = (lesson: string, page: string) => {
      const file = path.join(/*turbopackIgnore: true*/ dir, lesson, `${page}.mdx`);
      assertNoCrossSourceLink(file);
      return file;
    };
    for (const l of after) {
      if (l.isNew && fs.existsSync(path.join(/*turbopackIgnore: true*/ dir, l.slug))) {
        return { ok: false, error: `The course already has a folder "${l.slug}". Choose another address for the lesson.` };
      }
      const old = before.find((b) => b.slug === l.slug && !l.isNew);
      for (const p of l.pages) {
        const file = fileOf(l.slug, p.slug);
        if (p.isNew) {
          if (fs.existsSync(file)) return { ok: false, error: `The course already has a file ${l.slug}/${p.slug}.mdx. Choose another address for the page.` };
          changes.push({ path: `${l.slug}/${p.slug}.mdx`, before: null, after: STARTER_LESSON_PAGE_MDX });
          created.push({ lesson: l.slug, page: p.slug, title: p.title });
          continue;
        }
        // A file that starts with its title as a heading shows it once, because the page leaves out a
        // heading equal to the title. With a new title the old one would appear, so it goes.
        // A renamed or opened page's file is listed also when it stays the same: it must still be the
        // text looked at here, and the one the content check reads. Hiding a page doesn't need that,
        // so a page can be hidden right after it was published.
        const was = old!.pages.find((b) => b.slug === p.slug)!;
        const renamed = p.title !== was.title;
        if (!renamed && !opened.some((o) => o.lesson === l.slug && o.page === p.slug)) continue;
        if (!fs.existsSync(file)) continue;
        const source = fs.readFileSync(file, "utf8");
        changes.push({ path: `${l.slug}/${p.slug}.mdx`, before: source, after: renamed ? stripDuplicateTitleHeading(source, was.title) : source });
      }
    }
    const next = editedYaml<RawRow>(
      "offering.yaml",
      text,
      (doc) => editOutline(doc, before, after),
      (raw) => changedOffering(raw, before, after),
      validateOfferingContent
    );
    changes.push({ path: "offering.yaml", before: text, after: next });
    return { ok: true, changes, opened, created, summary };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
