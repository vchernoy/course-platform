/**
 * Student progress (#63): which pages of an offering a person marked as done. Kept in the person's
 * Clerk account (privateMetadata.progress, server-only), so the platform needs no database:
 *
 *   { "investing-basics-next": ["lesson-01-intro", "lesson-01-etfs"], … }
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

function bytes(p: Progress): number {
  return Buffer.byteLength(JSON.stringify(p), "utf8");
}

/** Progress trimmed to the byte budget, keeping `keep` (the offering just changed) as long as possible. */
export function withinBudget(p: Progress, keep: string, budget = PROGRESS_BUDGET_BYTES): Progress {
  const out: Progress = { ...p };
  for (const k of Object.keys(out)) {
    if (bytes(out) <= budget) return out;
    if (k !== keep) delete out[k];
  }
  const pages = [...(out[keep] ?? [])];
  while (pages.length && bytes({ ...out, [keep]: pages }) > budget) pages.pop();
  if (pages.length) out[keep] = pages;
  else delete out[keep];
  return out;
}

/** Whatever is stored, as clean Progress (unknown shapes and bad slugs dropped). */
export function parseProgress(raw: unknown): Progress {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Progress = {};
  for (const [offering, pages] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_OFFERINGS)) {
    if (!isSafeSlug(offering) || !Array.isArray(pages)) continue;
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
  const current = new Set((progress[offering] ?? []).filter((p) => valid.has(p)));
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
  const done = new Set((progress[offering] ?? []).filter((p) => open.has(p)));
  return { done, doneCount: done.size, total: open.size };
}

/**
 * The `progress` value to send to Clerk's updateUserMetadata, which deep-merges objects: an offering
 * that is no longer there must be sent as null to be removed (arrays are replaced whole).
 */
export function progressPatch(stored: unknown, next: Progress): Record<string, string[] | null> {
  const patch: Record<string, string[] | null> = { ...next };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const k of Object.keys(stored)) if (!(k in next)) patch[k] = null;
  }
  return patch;
}
