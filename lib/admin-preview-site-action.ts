"use server";

import { approvedPythonSite } from "@/lib/site-python-trust";
import { canAdminAccessSite, canAdminMutateSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { notLoadedText } from "@/lib/content-file-problem";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import type { SiteMdxPreviewSerialization } from "@/lib/mdx-site-preview-serialize";
import { serializeSiteMdxPreviewHtml } from "@/lib/mdx-site-preview-serialize";
import { listSitePageSlugs, loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

export async function previewSiteMdxAction(
  siteSlug: string,
  pageSlug: string,
  mdx: string,
  highlightPython = false
): Promise<SiteMdxPreviewSerialization> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminAccessSite(email, siteSlug)) {
    return { ok: false, error: notAllowedMessage("preview") };
  }

  if (!isSafeSlug(siteSlug)) {
    return { ok: false, error: "Invalid site slug." };
  }
  if (pageSlug !== "index" && !isSafeSlug(pageSlug)) {
    return { ok: false, error: "Invalid page slug." };
  }

  try {
    loadSite(siteSlug);
  } catch {
    return { ok: false, error: notLoadedText("sites", siteSlug) };
  }

  const pages = listSitePageSlugs(siteSlug);
  if (!pages.includes(pageSlug)) {
    return { ok: false, error: "Page not found on disk." };
  }

  return serializeSiteMdxPreviewHtml({ siteSlug, source: mdx, highlightPython: highlightPython === true && canAdminMutateSite(email, siteSlug) && approvedPythonSite(siteSlug) });
}
