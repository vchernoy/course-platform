/**
 * Student progress (#63): which pages of an offering a person marked as done. Stored per person
 * (field `progress`) in Upstash Redis, keyed by their verified email, or in their Clerk
 * privateMetadata without Redis (lib/user-state.ts). Each page is its own key, so a save can send
 * just that key: the patch deep-merges (in Redis under compare-and-set, in Clerk by its own merge),
 * and two saves from two tabs never overwrite each other.
 *
 *   { "investing-basics-next": { "lesson-01-intro": 1, "lesson-01-etfs": 1 }, … }
 *
 * Clerk allows 8 KB of metadata per user (the budget is kept in Redis too). Progress is kept under PROGRESS_BUDGET_BYTES (serialized),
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

/** Serialized size as stored. */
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
 * dropped on the way, so renamed lessons don't pile up. `hiddenSlugs`: pages of the offering this
 * viewer can't open now (hidden or scheduled). Their marks wait for them while there is room; over
 * the budget they go first, before another offering loses anything.
 */
export function withPage(progress: Progress, offering: string, page: string, done: boolean, pageSlugs: readonly string[], hiddenSlugs: readonly string[] = []): Progress {
  const valid = new Set([...pageSlugs, ...hiddenSlugs]);
  const current = new Set(pagesOf(progress, offering).filter((p) => valid.has(p)));
  if (done && valid.has(page)) current.add(page);
  else current.delete(page);
  const next: Progress = { ...progress };
  // The offering's pages in course order, then the hidden ones.
  const ordered = [...pageSlugs, ...hiddenSlugs].filter((p) => current.has(p)).slice(0, MAX_PAGES_PER_OFFERING);
  if (ordered.length) next[offering] = ordered;
  else delete next[offering];
  if (Object.keys(next).length > MAX_OFFERINGS) delete next[Object.keys(next).find((k) => k !== offering)!];
  if (bytes(next) <= PROGRESS_BUDGET_BYTES) return next;
  // Trimmed as if the hidden pages had no marks, so no other offering pays for them. Then the marks
  // that still fit go back.
  const hidden = new Set(hiddenSlugs.filter((p) => !pageSlugs.includes(p)));
  const open = ordered.filter((p) => !hidden.has(p));
  const out = withinBudget(open.length ? { ...next, [offering]: open } : next, offering);
  if (!open.length) return out;
  for (const p of ordered) {
    if (!hidden.has(p)) continue;
    const more = { ...out, [offering]: [...pagesOf(out, offering), p] };
    if (bytes(more) > PROGRESS_BUDGET_BYTES) break;
    out[offering] = more[offering]!;
  }
  return out;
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
  // Offerings stored past what parseProgress reads (the offering cap, bad slugs) are cleared too.
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const o of Object.keys(stored)) if (!Object.hasOwn(next, o) && !Object.hasOwn(before, o)) patch[o] = null;
  }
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

/**
 * The patch that marks one page done or not. Normally just that page's key (pagePatch), which Clerk
 * deep-merges, so saves from two tabs can't erase each other. A full, trimmed rewrite (fullPatch of
 * withPage) instead whenever the merged result would not read back with the page in it: over the
 * byte budget, past the offering cap or past the page cap.
 */
export function progressPatch(stored: unknown, offering: string, page: string, done: boolean, pageSlugs: readonly string[], hiddenSlugs: readonly string[] = []): Record<string, Record<string, 1 | null> | null> {
  if (!done) return pagePatch(offering, page, false);
  const current = parseProgress(stored);
  const pages = pagesOf(current, offering);
  const isNewOffering = !Object.hasOwn(current, offering);
  const rawOfferings = stored && typeof stored === "object" && !Array.isArray(stored) ? Object.keys(stored).length : 0;
  const grown = { ...current, [offering]: [...new Set([...pages, page])] };
  const fits =
    storedBytes(grown) <= PROGRESS_BUDGET_BYTES &&
    (!isNewOffering || rawOfferings < MAX_OFFERINGS) &&
    grown[offering]!.length <= MAX_PAGES_PER_OFFERING &&
    parseProgress({ ...(stored as object), ...toStored(grown) })[offering]?.includes(page) === true;
  return fits ? pagePatch(offering, page, true) : fullPatch(stored, withPage(current, offering, page, true, pageSlugs, hiddenSlugs));
}
