/**
 * Referral links to a course's sales page on a site (#24, `salesPage` in offering.yaml). Server-only.
 *
 * The Share page links to `/s/<site>[/<page>]?ref=<code>&c=<course>` when the course has a
 * `salesPage` anyone may read, else to `/p/<course>?ref=<code>` (still accepted for old links). The
 * middleware keeps the click under `<site>/<page>:<course>`, signed, so the course is fixed when the
 * link is opened. It counts (on the page, when it moves into the profile, at checkout) only while
 * that page is still exactly that course's sales page (of the site's own customer) and open to
 * anyone: a `salesPage` added or moved later never takes old clicks, and a `?ref` on any other site
 * page, or without `c`, counts for nothing.
 */
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { hasOfferingLanding, listOfferingSlugs, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { sitePageHref } from "@/lib/no-access";
import { parseSalesPageKey } from "@/lib/referral-attribution";
import { sitePageView } from "@/lib/site-access";
import { loadSite, loadSitePageSource } from "@/lib/sites";

/**
 * The course whose `salesPage` is this site page, or null: none, more than one (a link couldn't say
 * which), or a course of another customer than the site's.
 */
export function offeringForSalesPage(site: string, page: string): string | null {
  const siteCustomer = customerOfSite(site);
  if (!siteCustomer) return null;
  const hits = listOfferingSlugs().filter((slug) => {
    try {
      const sp = loadOffering(slug).salesPage;
      return sp?.site === site && sp.page === page && customerOfOffering(slug) === siteCustomer;
    } catch {
      return false;
    }
  });
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * Whether a click on this course's sales page counts for it now: the page is still exactly its
 * sales page, and anyone may read the page (as the Share page requires to hand out the link).
 */
export function salesPageClickCounts(site: string, page: string, offering: string, nowMs: number = Date.now()): boolean {
  return offeringForSalesPage(site, page) === offering && salesPageOpenToAnyone(site, page, nowMs);
}

/**
 * Whether clicks on `/p/<course>` are kept for this slug: an offering that exists and has a landing
 * page (public or unlisted). Also while it is a draft or before its `opensAt`: a click made while the
 * page was open must not be lost because the course is closed when the visitor signs in.
 */
export function offeringTakesClicks(slug: string): boolean {
  try {
    return hasOfferingLanding(loadOffering(slug));
  } catch {
    return false;
  }
}

/**
 * The course a click key (lib/referral-attribution.ts) counts for: a course slug while
 * offeringTakesClicks; a sales page key's own course while salesPageClickCounts; else null (the
 * click is ignored).
 */
export function offeringForClickKey(key: string, nowMs: number = Date.now()): string | null {
  const sp = parseSalesPageKey(key);
  if (!sp) return offeringTakesClicks(key) ? key : null;
  return salesPageClickCounts(sp.site, sp.page, sp.offering, nowMs) ? sp.offering : null;
}

/** Whether a visitor who isn't signed in may read this site page now (not a draft, not private, not locked). */
export function salesPageOpenToAnyone(site: string, page: string, nowMs: number = Date.now()): boolean {
  try {
    const view = sitePageView(loadSite(site), page, { isTeam: false }, nowMs);
    if (!view || view.locked || view.visibility === "private") return false;
    loadSitePageSource(site, page);
    return true;
  } catch {
    return false;
  }
}

/**
 * A referral link of this course (path and query): its sales page on a site,
 * `/s/<site>[/<page>]?ref=<code>&c=<course>`, when it has one that anyone may read and that is only
 * this course's; else `/p/<course>?ref=<code>`.
 */
export function referralLinkHref(slug: string, offering: Pick<OfferingMeta, "salesPage">, code: string, nowMs: number = Date.now()): string {
  const sp = offering.salesPage;
  if (sp && salesPageClickCounts(sp.site, sp.page, slug, nowMs)) return `${sitePageHref(sp)}?${new URLSearchParams({ ref: code, c: slug }).toString()}`;
  return `/p/${slug}?${new URLSearchParams({ ref: code }).toString()}`;
}
