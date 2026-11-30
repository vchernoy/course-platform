/**
 * "View as" for owners and editors: see an offering the way a student (enrolled, released pages
 * only) or a visitor (not enrolled) sees it. Stored in a cookie set by POST /api/view-as.
 *
 * The cookie only ever takes rights away, and only from an editor: for anyone else it is ignored,
 * so setting it by hand gains nothing.
 */
export const VIEW_AS_COOKIE = "cp_view_as";
export const VIEW_AS_MAX_AGE_SECONDS = 8 * 3600;

export type ViewAs = "student" | "visitor";

export function parseViewAs(value: unknown): ViewAs | null {
  return value === "student" || value === "visitor" ? value : null;
}

/**
 * Where to go after switching: a same-site path only (no scheme, host or `//`). Switching to visitor
 * from inside the course lands on its public page, since the course itself is closed to visitors.
 */
export function viewAsReturnPath(raw: unknown, offeringSlug: string, mode: ViewAs | null): string {
  const path = typeof raw === "string" && /^\/(?![/\\])[^\s]*$/.test(raw) ? raw : `/offerings/${offeringSlug}`;
  const bare = path.split(/[?#]/)[0]!;
  if (mode === "visitor" && (bare === `/offerings/${offeringSlug}` || bare.startsWith(`/offerings/${offeringSlug}/`))) {
    return `/p/${offeringSlug}`;
  }
  return path;
}
