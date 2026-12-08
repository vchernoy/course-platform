// Client-safe (no server imports): used by the 403 page's client part.

/** The course's slug when the path is one of its pages (`/offerings/<slug>` or a page under it). */
export function offeringSlugFromPath(pathname: string | null | undefined): string | null {
  const m = /^\/offerings\/([^/?#]+)(?:\/|$)/.exec(pathname ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}
