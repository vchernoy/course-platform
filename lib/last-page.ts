/**
 * The last page a student opened in each course (#294), so "Continue" on the course page leads
 * there. Stored per person as `lastPages` in their state (lib/user-state.ts):
 *
 *   lastPages: { <offering>: <page> }
 *
 * Only a bookmark: a missing or outdated one just means the course page falls back to the first
 * page not done yet. Readers must look the page up among the pages the viewer can open now
 * (resumeLinks), since a stored page can later be removed, renamed or closed again.
 */
import { isSafeSlug } from "@/lib/slug";

export type LastPages = Record<string, string>;

/**
 * Serialized limit. Without Redis the state shares Clerk's 8 KB per user with progress and self-test
 * results (lib/progress.ts), so this stays small: about ten courses.
 */
export const LAST_PAGES_BUDGET_BYTES = 600;

/** What's stored, tolerating anything malformed (dropped). */
export function parseLastPages(raw: unknown): LastPages {
  const out: LastPages = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [offering, page] of Object.entries(raw as Record<string, unknown>)) {
    if (isSafeSlug(offering) && typeof page === "string" && isSafeSlug(page)) out[offering] = page;
  }
  return out;
}

/** One offering's last page, own keys only (a slug like "constructor" is just a key). */
export function lastPageOf(pages: LastPages, offering: string): string | undefined {
  return Object.hasOwn(pages, offering) ? pages[offering] : undefined;
}

/**
 * The patch that remembers one page (lib/user-state.ts mergePatch), or null when it is stored
 * already. Over the budget, the courses first opened longest ago are dropped.
 */
export function lastPagePatch(stored: unknown, offering: string, page: string, budget = LAST_PAGES_BUDGET_BYTES): Record<string, string | null> | null {
  const next = parseLastPages(stored);
  if (lastPageOf(next, offering) === page) return null;
  next[offering] = page;
  const patch: Record<string, string | null> = { [offering]: page };
  for (const other of Object.keys(next)) {
    if (JSON.stringify(next).length <= budget) break;
    if (other === offering) continue;
    delete next[other];
    patch[other] = null;
  }
  return patch;
}

/**
 * Where the course page's buttons lead. `lessons` are the pages this viewer can open, so a stored
 * page that is a draft, not open yet or gone is never offered.
 *
 * - `main`: the last page opened; else, once something is done, the first page not done; else none
 *   (the course hasn't been started: "Open first lesson").
 * - `next`: the first page not done, when "Continue" leads to another page.
 */
export function resumeLinks<L extends { lessonSlug: string }>(lessons: readonly L[], done: ReadonlySet<string>, last: string | undefined): { main?: L; next?: L } {
  const opened = last === undefined ? undefined : lessons.find((l) => l.lessonSlug === last);
  const todo = done.size ? lessons.find((l) => !done.has(l.lessonSlug)) : undefined;
  if (!opened) return { main: todo };
  return { main: opened, next: todo === opened ? undefined : todo };
}
