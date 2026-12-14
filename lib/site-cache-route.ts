import { isSafeSlug } from "@/lib/slug";

/**
 * Query parameters a site page or the proxy reacts to on the server: referral links (ref, c; #24),
 * discount-code links (code), and the answers forms send back without JavaScript (contact,
 * subscribed). A request with any of them is rendered per request (app/s).
 */
export const PER_REQUEST_SITE_PARAMS = ["ref", "c", "code", "contact", "subscribed"] as const;

/**
 * Routes under /s/<site>/ that are not pages: the site's link-preview card (app/s/[siteSlug]/opengraph-image).
 * They stay on app/s, which caches them itself.
 */
const SITE_ROUTE_FILES = new Set(["opengraph-image", "twitter-image", "icon", "apple-icon"]);

/** The folder of the site pages cached for every signed-out reader (#257). Not a public path. */
export const SIGNED_OUT_SITE_PREFIX = "/s-anon";

/**
 * Where proxy.ts sends a signed-out reader's request for a site page: /s/<site>[/<page>] →
 * /s-anon/<site>[/<page>], a copy the CDN keeps (app/s-anon). null: render it per request (app/s)
 * — not a site page (/s/<site>/opengraph-image is the site's preview card), /s/<site>/index (app/s
 * redirects it), or a query that matters on the server.
 * The caller checks that nobody is signed in.
 */
export function signedOutSitePath(method: string, pathname: string, searchParams: URLSearchParams): string | null {
  if (method !== "GET" && method !== "HEAD") return null;
  const m = /^\/s\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
  if (!m) return null;
  const [, siteSlug, pageSlug] = m;
  if (!isSafeSlug(siteSlug!)) return null;
  if (pageSlug !== undefined && (pageSlug === "index" || SITE_ROUTE_FILES.has(pageSlug) || !isSafeSlug(pageSlug))) return null;
  if (PER_REQUEST_SITE_PARAMS.some((p) => searchParams.has(p))) return null;
  return `${SIGNED_OUT_SITE_PREFIX}${pathname.slice("/s".length)}`;
}

/** The cached copies are reached only through the rewrite: asked for directly, they don't exist. */
export function isSignedOutSitePath(pathname: string): boolean {
  return pathname === SIGNED_OUT_SITE_PREFIX || pathname.startsWith(`${SIGNED_OUT_SITE_PREFIX}/`);
}
