/**
 * A course's outline as the admin's outline editor shows and sends it: lessons (offering.yaml
 * `modules`) with their pages, in order. Runs in the browser too, so nothing here reads files; the
 * server checks everything again (lib/admin-outline.ts).
 */
import { isSafeSlug } from "@/lib/slug";

/** `hidden`: its own `draft`. `isNew`: added in the editor, not in the course yet. `opensAt`: only shown. */
export type OutlinePage = { slug: string; title: string; hidden: boolean; isNew?: boolean; opensAt?: string };
/** `live`: it has a live session, which follows the lesson when it is hidden. */
export type OutlineLesson = OutlinePage & { pages: OutlinePage[]; live?: boolean };

export const OUTLINE_TITLE_MAX = 240;
const MAX_LESSONS = 200;
const MAX_PAGES = 1000;

/** Names a page can't have: other addresses of the course (`/offerings/<course>/help`) and the live-session note. */
export const RESERVED_PAGE_SLUGS = ["help", "search", "calendar", "telegram", "live"];
/** Folders of a course that aren't lessons. */
const RESERVED_LESSON_SLUGS = ["assets", "config"];

/** A title as it is saved: one line, no spaces around it. */
export const cleanTitle = (title: string) => title.trim().replace(/\s+/g, " ");

/** Whether only spaces differ, which the editor and the server ignore. */
export const sameTitle = (a: string, b: string) => cleanTitle(a) === cleanTitle(b);

function titleProblem(title: string): string | null {
  const t = cleanTitle(title);
  if (!t) return "Every lesson and page needs a title.";
  return t.length > OUTLINE_TITLE_MAX ? `A title is longer than ${OUTLINE_TITLE_MAX} characters.` : null;
}

function newSlugProblem(slug: string, taken: ReadonlySet<string>, reserved: readonly string[]): string | null {
  if (!isSafeSlug(slug)) return `"${slug}" can't be an address: use lowercase letters, digits and single hyphens, at most 120 characters.`;
  if (reserved.includes(slug)) return `"${slug}" is used by the course itself. Choose another address.`;
  return taken.has(slug) ? `"${slug}" is already used in this course. Choose another address.` : null;
}

/** Why a page (or a lesson) with this new address can't be added to the outline, or null. */
export function newPageProblem(outline: readonly OutlineLesson[], slug: string): string | null {
  return newSlugProblem(slug, new Set(outline.flatMap((l) => l.pages.map((p) => p.slug))), RESERVED_PAGE_SLUGS);
}
export function newLessonProblem(outline: readonly OutlineLesson[], slug: string): string | null {
  return newSlugProblem(slug, new Set(outline.map((l) => l.slug)), RESERVED_LESSON_SLUGS);
}

/** An outline sent by a browser, with only the fields known here; null when it isn't one. New entries are always hidden. */
export function parseOutline(raw: unknown): OutlineLesson[] | null {
  const isRow = (r: unknown): r is Record<string, unknown> => typeof r === "object" && r !== null && !Array.isArray(r);
  const entry = (r: Record<string, unknown>): OutlinePage | null =>
    typeof r.slug === "string" && typeof r.title === "string" && typeof r.hidden === "boolean"
      ? { slug: r.slug, title: cleanTitle(r.title), hidden: r.hidden, ...(r.isNew === true ? { isNew: true } : {}) }
      : null;
  if (!Array.isArray(raw) || raw.length > MAX_LESSONS) return null;
  const out: OutlineLesson[] = [];
  let pages = 0;
  for (const l of raw) {
    if (!isRow(l) || !Array.isArray(l.pages) || (pages += l.pages.length) > MAX_PAGES) return null;
    const lesson = entry(l);
    if (!lesson) return null;
    const own: OutlinePage[] = [];
    for (const p of l.pages) {
      const page = isRow(p) ? entry(p) : null;
      if (!page) return null;
      // A new lesson hides its pages with itself, so opening it opens them all at once.
      own.push(page.isNew ? { ...page, hidden: !lesson.isNew } : page);
    }
    out.push({ ...lesson, ...(lesson.isNew ? { hidden: true } : {}), pages: own });
  }
  return out;
}

/** Same members, whatever the order. */
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));

/**
 * Why `after` isn't an outline this course can have, or null. Lessons and pages can be added,
 * renamed, hidden, opened and moved; none can disappear, change its slug or go to another lesson.
 */
export function outlineProblem(before: readonly OutlineLesson[], after: readonly OutlineLesson[]): string | null {
  const slugs = before.flatMap((l) => l.pages.map((p) => p.slug));
  if (new Set(slugs).size !== slugs.length || new Set(before.map((l) => l.slug)).size !== before.length) {
    return "Two lessons or two pages of this course have the same slug. Correct offering.yaml by hand first.";
  }
  const changed = "This isn't the outline of this course any more. Reload the page.";
  if (!sameSet(after.filter((l) => !l.isNew).map((l) => l.slug), before.map((l) => l.slug))) return changed;
  const lessons = new Set(before.map((l) => l.slug));
  const pages = new Set(slugs);
  for (const l of after) {
    const old = before.find((b) => b.slug === l.slug && !l.isNew);
    if (!sameSet(l.pages.filter((p) => !p.isNew).map((p) => p.slug), old?.pages.map((p) => p.slug) ?? [])) return changed;
    if (!l.pages.length) return `Lesson "${l.title}" needs at least one page.`;
    if (l.isNew) {
      const problem = newSlugProblem(l.slug, lessons, RESERVED_LESSON_SLUGS);
      if (problem) return problem;
      lessons.add(l.slug);
    }
    for (const p of l.pages) {
      if (!p.isNew) continue;
      const problem = newSlugProblem(p.slug, pages, RESERVED_PAGE_SLUGS);
      if (problem) return problem;
      pages.add(p.slug);
    }
    for (const row of [l, ...l.pages]) {
      // A title nobody touched may be anything the file already has.
      const was = row === l ? old : old?.pages.find((p) => p.slug === row.slug);
      const problem = was && sameTitle(was.title, row.title) ? null : titleProblem(row.title);
      if (problem) return problem;
    }
  }
  return null;
}

const order = (rows: readonly OutlinePage[]) => rows.filter((r) => !r.isNew).map((r) => r.slug).join("\n");

/** What saving would change, one line each, for the question before it and for the commit. */
export function outlineChanges(before: readonly OutlineLesson[], after: readonly OutlineLesson[]): string[] {
  const out: string[] = [];
  const row = (kind: "Lesson" | "Page", was: OutlinePage, now: OutlinePage, live = false) => {
    const title = cleanTitle(now.title);
    if (!sameTitle(title, was.title)) out.push(`${kind} "${was.title}" is renamed to "${title}".`);
    if (now.hidden && !was.hidden) out.push(`${kind} "${title}" is hidden from students${kind === "Lesson" ? `, with all its pages${live ? " and its live session (calendar, reminders)" : ""}` : ""}.`);
    if (!now.hidden && was.hidden) out.push(`${kind} "${title}" is no longer hidden.`);
  };
  for (const l of after) {
    const old = before.find((b) => b.slug === l.slug && !l.isNew);
    if (!old) out.push(`Lesson "${cleanTitle(l.title)}" (${l.slug}) is added, hidden.`);
    else row("Lesson", old, l, old.live);
    for (const p of l.pages) {
      const was = old?.pages.find((b) => b.slug === p.slug && !p.isNew);
      if (was) row("Page", was, p);
      else out.push(`Page "${cleanTitle(p.title)}" (${p.slug}) is added to lesson "${cleanTitle(l.title)}", hidden.`);
    }
    if (old && order(l.pages) !== order(old.pages)) out.push(`The pages of lesson "${cleanTitle(l.title)}" get a new order.`);
  }
  if (order(after) !== order(before)) out.push("The lessons get a new order.");
  return out;
}
