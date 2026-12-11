import { canAdminMutateSite } from "@/lib/admin-auth";
import { canEditOfferingNow, viewAsFor } from "@/lib/authz";
import {
  effectiveOfferingVisibility,
  hasOfferingLanding,
  isPublicOfferingLanding,
  listOfferingSlugs,
  loadOffering,
  type OfferingMeta,
} from "@/lib/offerings";
import { effectiveSiteVisibility, listSiteSlugs, loadSite } from "@/lib/sites";
import { siteEntryHref, siteListedPublicly, siteRelease, siteStateLabel } from "@/lib/site-access";

/** `label` (Draft, Opens …) is set only for offerings listed because the viewer edits them (#73). */
export type ListedOffering = { slug: string; offering: OfferingMeta; unlisted: boolean; label?: string };
/** `label` (Draft, Opens …, Private, Unlisted) is set only for sites listed because the viewer edits them. */
export type ListedSite = { slug: string; title: string; href: string; unlisted: boolean; label?: string };

/**
 * Which listings a viewer sees. Public items are listed for everyone. Unlisted ones work like
 * drafts: reachable by link, but listed only for the offering's (or site's) owners and editors,
 * marked "Unlisted" — and not while an editor is viewing as a student or visitor.
 */
export function listingVisible(visibility: string, isEditor: boolean): { show: boolean; unlisted: boolean } {
  if (visibility === "public") return { show: true, unlisted: false };
  if (visibility === "unlisted") return { show: isEditor, unlisted: true };
  return { show: false, unlisted: false };
}

/** Course pages (`/p/<slug>`) this viewer may see listed, minus `exclude` (e.g. their own courses). */
export async function listedOfferings(email: string | undefined, exclude: ReadonlySet<string> = new Set()): Promise<ListedOffering[]> {
  const out: ListedOffering[] = [];
  for (const slug of safeList(listOfferingSlugs)) {
    if (exclude.has(slug)) continue;
    let offering: OfferingMeta;
    try {
      offering = loadOffering(slug);
    } catch {
      continue; // an invalid offering never breaks a listing
    }
    if (!isPublicOfferingLanding(offering)) {
      // A draft or scheduled offering is listed for its owners and editors only, marked, so they
      // can find its landing preview (#73).
      if (hasOfferingLanding(offering) && (await canEditOfferingNow(email, slug))) {
        out.push({ slug, offering, unlisted: true, label: offering.draft ? "Draft" : `Opens ${offering.opensAt}` });
      }
      continue;
    }
    const v = listingVisible(effectiveOfferingVisibility(offering), await canEditOfferingNow(email, slug));
    if (v.show) out.push({ slug, offering, unlisted: v.unlisted });
  }
  return out;
}

/** Sites (`/s/<slug>`) this viewer may see listed. */
export async function listedSites(email: string | undefined): Promise<ListedSite[]> {
  // Editors previewing as a student or visitor see what those see (the mode is per user, so any
  // offering they edit reports it; null when they edit none).
  const previewing = await previewingAnywhere(email);
  const now = Date.now();
  const out: ListedSite[] = [];
  for (const slug of safeList(listSiteSlugs)) {
    try {
      const site = loadSite(slug);
      const visibility = effectiveSiteVisibility(site);
      const editor = !previewing && canAdminMutateSite(email, slug);
      if (siteListedPublicly(site, now)) {
        out.push({ slug, title: site.title, href: siteEntryHref(slug, site, now), unlisted: false });
      } else if (editor) {
        // Unlisted, private, draft and scheduled sites: listed for their editors only, marked (#73).
        const label = siteStateLabel({ visibility, release: siteRelease(site, now) });
        out.push({ slug, title: site.title, href: `/s/${slug}`, unlisted: visibility === "unlisted", ...(label ? { label } : {}) });
      }
    } catch {
      continue;
    }
  }
  return out;
}

async function previewingAnywhere(email: string | undefined): Promise<boolean> {
  if (!email) return false;
  for (const slug of safeList(listOfferingSlugs)) if (await viewAsFor(email, slug)) return true;
  return false;
}

function safeList(list: () => string[]): string[] {
  try {
    return list();
  } catch {
    return [];
  }
}
