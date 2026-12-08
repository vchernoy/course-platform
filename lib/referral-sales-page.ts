/**
 * Referral links to a course's sales page on a site (#24, `salesPage` in offering.yaml). Server-only.
 *
 * The Share page links to `/s/<site>[/<page>]?ref=<code>` when the course has a `salesPage` anyone
 * may read, else to `/p/<course>?ref=<code>` (still accepted for old links). The middleware keeps a
 * click on a site page under the page's key (it runs on the edge and can't read offering.yaml); this
 * maps the key to the one course whose `salesPage` that page is. A page that isn't exactly one
 * course's sales page (of the site's own customer) credits nobody, so a `?ref` on any other site
 * page is ignored.
 */
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { listOfferingSlugs, loadOffering, type OfferingMeta } from "@/lib/offerings";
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

/** The course a click key (lib/referral-attribution.ts) is for: a course slug as is, a sales page key mapped. */
export function offeringForClickKey(key: string): string | null {
  const sp = parseSalesPageKey(key);
  return sp ? offeringForSalesPage(sp.site, sp.page) : key;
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
 * Where a referral link of this course points (without `?ref`): its sales page on a site when it
 * has one that anyone may read and that is only this course's, else `/p/<course>`.
 */
export function referralLinkPath(slug: string, offering: Pick<OfferingMeta, "salesPage">, nowMs: number = Date.now()): string {
  const sp = offering.salesPage;
  if (sp && salesPageOpenToAnyone(sp.site, sp.page, nowMs) && offeringForSalesPage(sp.site, sp.page) === slug) return sitePageHref(sp);
  return `/p/${slug}`;
}
