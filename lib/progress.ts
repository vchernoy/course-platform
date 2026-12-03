/**
 * Student progress (#63): which pages of an offering a person marked as done. Kept in the person's
 * Clerk account (privateMetadata.progress, server-only), so the platform needs no database. Each
 * page is its own key, so a save can send just that key: Clerk deep-merges metadata objects, and two
 * saves from two tabs never overwrite each other.
 *
 *   { "investing-basics-next": { "lesson-01-intro": 1, "lesson-01-etfs": 1 }, … }
 *
 * Clerk allows 8 KB of metadata per user. Progress is kept under PROGRESS_BUDGET_BYTES (serialized),
 * leaving room for other metadata: when a save would go over, other offerings are dropped first
 * (oldest first), then the latest pages of this one.
 */
import { isSafeSlug } from "@/lib/slug";

export type Progress = Record<string, string[]>;

export const MAX_OFFERINGS = 40;
export const MAX_PAGES_PER_OFFERING = 300;
export const PROGRESS_BUDGET_BYTES = 6000;

/** The done pages of one offering; own keys only, so a slug like "constructor" never hits Object's. */
export function pagesOf(progress: Progress, offering: string): string[] {
  return Object.hasOwn(progress, offering) && Array.isArray(progress[offering]) ? progress[offering]! : [];
}

export type StoredProgress = Record<string, Record<string, 1>>;

/** The stored (object) form of progress. */
export function toStored(p: Progress): StoredProgress {
  return Object.fromEntries(Object.entries(p).map(([o, pages]) => [o, Object.fromEntries(pages.map((pg) => [pg, 1 as const]))]));
}

/** Serialized size as stored in Clerk. */
export function storedBytes(p: Progress): number {
  return Buffer.byteLength(JSON.stringify(toStored(p)), "utf8");
}
const bytes = storedBytes;

/** Progress trimmed to the byte budget, keeping `keep` (the offering just changed) as long as possible. */
export function withinBudget(p: Progress, keep: string, budget = PROGRESS_BUDGET_BYTES): Progress {
  const out: Progress = { ...p };
  for (const k of Object.keys(out)) {
    if (bytes(out) <= budget) return out;
    if (k !== keep) delete out[k];
  }
  const pages = [...pagesOf(out, keep)];
  while (pages.length && bytes({ ...out, [keep]: pages }) > budget) pages.pop();
  if (pages.length) out[keep] = pages;
  else delete out[keep];
  return out;
}

/** Whatever is stored, as clean Progress (unknown shapes and bad slugs dropped). */
export function parseProgress(raw: unknown): Progress {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Progress = {};
  for (const [offering, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_OFFERINGS)) {
    if (!isSafeSlug(offering) || !value || typeof value !== "object") continue;
    // The object form ({ page: 1 }); a plain list is read too.
    const pages: unknown[] = Array.isArray(value) ? value : Object.entries(value as Record<string, unknown>).filter(([, v]) => v).map(([k]) => k);
    const clean = [...new Set(pages.filter((p): p is string => typeof p === "string" && isSafeSlug(p)))].slice(0, MAX_PAGES_PER_OFFERING);
    if (clean.length) out[offering] = clean;
  }
  return out;
}

/**
 * Progress with one page marked done or not. Pages no longer in the offering (`pageSlugs`) are
 * dropped on the way, so renamed lessons don't pile up.
 */
export function withPage(progress: Progress, offering: string, page: string, done: boolean, pageSlugs: readonly string[]): Progress {
  const valid = new Set(pageSlugs);
  const current = new Set(pagesOf(progress, offering).filter((p) => valid.has(p)));
  if (done && valid.has(page)) current.add(page);
  else current.delete(page);
  const next: Progress = { ...progress };
  // Keep the offering's pages in course order.
  const ordered = pageSlugs.filter((p) => current.has(p)).slice(0, MAX_PAGES_PER_OFFERING);
  if (ordered.length) next[offering] = ordered;
  else delete next[offering];
  if (Object.keys(next).length > MAX_OFFERINGS) delete next[Object.keys(next).find((k) => k !== offering)!];
  return withinBudget(next, offering);
}

/** Done pages of an offering among the pages this viewer can open, and how many those are. */
export function offeringProgress(progress: Progress, offering: string, pageSlugs: readonly string[]): { done: Set<string>; doneCount: number; total: number } {
  const open = new Set(pageSlugs);
  const done = new Set(pagesOf(progress, offering).filter((p) => open.has(p)));
  return { done, doneCount: done.size, total: open.size };
}

/** The metadata patch for one page: only that key, so concurrent saves of other pages merge. */
export function pagePatch(offering: string, page: string, done: boolean): Record<string, Record<string, 1 | null>> {
  return { [offering]: { [page]: done ? 1 : null } };
}

/**
 * A patch that turns what is stored into `next` (used when trimming to the byte budget): every stored
 * page or offering that is not in `next` is sent as null, which is how Clerk's deep merge removes it.
 */
export function fullPatch(stored: unknown, next: Progress): Record<string, Record<string, 1 | null> | null> {
  const patch: Record<string, Record<string, 1 | null> | null> = toStored(next);
  const before = parseProgress(stored);
  for (const [o, pages] of Object.entries(before)) {
    if (!Object.hasOwn(next, o)) {
      patch[o] = null;
      continue;
    }
    const keep = new Set(pagesOf(next, o));
    for (const pg of pages) if (!keep.has(pg)) (patch[o] as Record<string, 1 | null>)[pg] = null;
  }
  return patch;
}
