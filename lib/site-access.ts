import { publicSitePath, siteHomePage } from "@/lib/site-mount";
import { releaseState, type ReleaseState } from "@/lib/offering-release";
import { effectiveSiteVisibility, VISIBILITY_RANK, type SiteAccess, type SiteMeta, type SiteVisibility } from "@/lib/sites";

/**
 * Who may open a site and its pages (#73). Two separate questions:
 * - **Is it finished?** `draft` / `opensAt` on the site or a page. Until it opens, only the site's
 *   team (owners, editors and viewers in admins.yaml) can open it, whatever its visibility.
 * - **Who sees it once it is?** `visibility`: `public` (everyone, indexed), `unlisted` (anyone with
 *   the link, not indexed, not in the menu of a public site) or `private` (the team plus the
 *   people in `sharedWith`, signed in under that email).
 * A page can only narrow its site (validated in lib/site-page-settings.ts); a draft site hides all its pages; a
 * page opens at the later of its own and its site's `opensAt`. Everyone else gets 404.
 */

/**
 * The current time for release checks. Signed-in readers' pages render per request; the copy cached for
 * signed-out readers (app/s-anon) is re-rendered within its `revalidate`, so a scheduled page opens to
 * them a few minutes late at most.
 */
export function siteNowMs(): number {
  return Date.now();
}

export type SiteViewer = {
  /** Normalized email of the signed-in user, if any. */
  email?: string;
  /** The name on the signed-in user's account, if any: kept with a message they send (lib/contact-submit.ts). */
  name?: string;
  /** Owner, editor or viewer of this site in admins.yaml. */
  isTeam: boolean;
  /** User groups of the site's customer this viewer is in (#47); loaded only for pages that need them. */
  groups?: ReadonlySet<string>;
  /** Whose calculator values and reading marks the page restores (lib/reader-scope.ts); set for anyone signed in, never on cached pages. */
  inputsScope?: string;
};

/** Anyone not signed in: the reader the CDN-cached site pages (app/s-anon) are rendered for. */
export const SIGNED_OUT_SITE_VIEWER: SiteViewer = Object.freeze({ isTeam: false });

export type SitePageView = {
  visibility: SiteVisibility;
  release: ReleaseState;
  /** Shown in the site menu for this viewer. */
  listed: boolean;
  /** Search engines may index it (public, open, and readable by anyone). */
  indexable: boolean;
  /**
   * The viewer may see the page exists but not read it (#47): "sign-in" (members or groups, signed
   * out) or "not-member" (signed in, not in the page's groups). Render the teaser, never the content.
   */
  locked?: "sign-in" | "not-member";
};

/** Who may read the page: its own `access`, else its site's, else public. */
export function sitePageAccess(site: SiteMeta, pageSlug: string): SiteAccess {
  return site.pages?.[pageSlug]?.access ?? site.access ?? { kind: "public" };
}

/** Whether this viewer may read a page with this access (the team always may). */
export function accessLock(access: SiteAccess, viewer: SiteViewer): SitePageView["locked"] {
  if (viewer.isTeam || access.kind === "public") return undefined;
  if (!viewer.email) return "sign-in";
  if (access.kind === "members") return undefined;
  return access.groups.some((g) => viewer.groups?.has(g)) ? undefined : "not-member";
}

/** The page's own visibility, or its site's. */
export function sitePageVisibility(site: SiteMeta, pageSlug: string): SiteVisibility {
  return site.pages?.[pageSlug]?.visibility ?? effectiveSiteVisibility(site);
}

/** Whether a page is open now (draft wins; the later opensAt of site and page). */
export function sitePageRelease(site: SiteMeta, pageSlug: string, nowMs: number): ReleaseState {
  const page = site.pages?.[pageSlug] ?? {};
  return releaseState({ draft: site.draft, opensAt: site.opensAt }, { draft: page.draft, opensAt: page.opensAt }, nowMs);
}

/** Whether the site itself is open now (its own draft / opensAt). */
export function siteRelease(site: SiteMeta, nowMs: number): ReleaseState {
  return releaseState({ draft: site.draft, opensAt: site.opensAt }, {}, nowMs);
}

function sharedFor(site: SiteMeta, pageSlug: string): Set<string> {
  return new Set([...(site.sharedWith ?? []), ...(site.pages?.[pageSlug]?.sharedWith ?? [])]);
}

/** Everyone the site or any of its pages is shared with. */
export function siteSharedEmails(site: SiteMeta): Set<string> {
  const all = new Set(site.sharedWith ?? []);
  for (const page of Object.values(site.pages ?? {})) for (const e of page.sharedWith ?? []) all.add(e);
  return all;
}

/** How this viewer may see a page, or null when they may not open it (render 404). */
export function sitePageView(site: SiteMeta, pageSlug: string, viewer: SiteViewer, nowMs: number): SitePageView | null {
  const visibility = sitePageVisibility(site, pageSlug);
  const release = sitePageRelease(site, pageSlug, nowMs);
  const open = release.state === "open";
  if (!viewer.isTeam) {
    if (!open) return null;
    if (visibility === "private" && !(viewer.email && sharedFor(site, pageSlug).has(viewer.email))) return null;
  }
  // A page narrowed to unlisted inside a more open site stays out of the menu (link only).
  const linkOnly = visibility === "unlisted" && VISIBILITY_RANK[effectiveSiteVisibility(site)] > VISIBILITY_RANK.unlisted;
  const access = sitePageAccess(site, pageSlug);
  const locked = accessLock(access, viewer);
  return {
    visibility,
    release,
    listed: viewer.isTeam || !linkOnly,
    indexable: open && visibility === "public" && access.kind === "public",
    ...(locked ? { locked } : {}),
  };
}

/** Whether the viewer may enter the site at all (its layout); each page still checks itself. */
export function canEnterSite(site: SiteMeta, viewer: SiteViewer, nowMs: number): boolean {
  if (viewer.isTeam) return true;
  if (siteRelease(site, nowMs).state !== "open") return false;
  if (effectiveSiteVisibility(site) !== "private") return true;
  return Boolean(viewer.email && siteSharedEmails(site).has(viewer.email));
}

/**
 * The site's own rule for its assets (`/api/site-assets/...`): anyone may fetch them when the site
 * is open and not private ("public", no sign-in needed); otherwise only the team and the people it
 * is shared with. A file that pages use is narrowed further, to the people who can read one of
 * those pages (lib/asset-access.ts), so a draft or group page's images stay with the page.
 */
export function siteAssetAccess(site: SiteMeta, viewer: SiteViewer | null, nowMs: number): "public" | "allowed" | "denied" {
  const open = siteRelease(site, nowMs).state === "open";
  if (open && effectiveSiteVisibility(site) !== "private") return "public";
  if (!viewer) return "denied";
  return canEnterSite(site, viewer, nowMs) ? "allowed" : "denied";
}

/**
 * The page a public listing links to: the home page (`index`) when anyone may find it, else the
 * first menu page that is public, open and readable without sign-in (a site whose home page is
 * still link-only, e.g. a course's sales page before launch, listed by its articles). Null when
 * there is none.
 */
export function siteEntryPage(site: SiteMeta, nowMs: number): string | null {
  const findable = (page: string) => {
    const view = sitePageView(site, page, { isTeam: false }, nowMs);
    return Boolean(view && view.listed && view.indexable);
  };
  const home = siteHomePage(site);
  if (findable(home)) return home;
  for (const item of site.navigation) if (item.page !== home && findable(item.page)) return item.page;
  return null;
}

/** The link to a site on public listings (lib/site-access.ts siteEntryPage). */
export function siteEntryHref(slug: string, site: SiteMeta, nowMs: number): string {
  const page = siteEntryPage(site, nowMs);
  return publicSitePath(slug, page ?? siteHomePage(site));
}

/**
 * Whether a site belongs on public listings (home page, dashboard for students): public and open,
 * with a page anyone may find (siteEntryPage).
 */
export function siteListedPublicly(site: SiteMeta, nowMs: number): boolean {
  return effectiveSiteVisibility(site) === "public" && siteRelease(site, nowMs).state === "open" && siteEntryPage(site, nowMs) !== null;
}

/** A short label for the team: Draft, Opens …, Private, Unlisted — or null for a public, open page. */
export function siteStateLabel(view: Pick<SitePageView, "visibility" | "release">): string | null {
  if (view.release.state === "draft") return "Draft";
  if (view.release.state === "scheduled") return `Opens ${view.release.opensAt.replace("T", " ")}`;
  if (view.visibility === "private") return "Private";
  if (view.visibility === "unlisted") return "Unlisted";
  return null;
}

/**
 * The label of what sets a page apart from its site, for the team's menu and page note: its own
 * draft or schedule, or a visibility narrower than the site's. Null when the page simply follows
 * its site (an unlisted site doesn't mark every page Unlisted; the site's own state shows on the
 * dashboard and in admin).
 */
export function sitePageOwnLabel(site: SiteMeta, view: Pick<SitePageView, "visibility" | "release">, nowMs: number): string | null {
  const siteRel = siteRelease(site, nowMs);
  if (view.release.state !== "open" && JSON.stringify(view.release) !== JSON.stringify(siteRel)) {
    return siteStateLabel({ visibility: view.visibility, release: view.release });
  }
  if (VISIBILITY_RANK[view.visibility] < VISIBILITY_RANK[effectiveSiteVisibility(site)]) {
    return siteStateLabel({ visibility: view.visibility, release: { state: "open" } });
  }
  return null;
}

