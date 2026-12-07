"use server";

import { invalidateAssetIndex } from "@/lib/asset-index";
import { findCollectionItem } from "@/lib/content-roots";
import { forbidden } from "next/navigation";
import { canAdminPublishSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import {
  createSitePageOnDisk,
  deleteSitePageOnDisk,
  type CreateSitePageInput,
} from "@/lib/admin-site-page-crud";
import { sitePageFilesystemMutationBlockedReason } from "@/lib/drafts/deployment-policy";
import { loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

/*
 * Create/delete write published pages under content/sites directly (no draft step), so they need
 * the publish right: site owners only (#118). Editors work through drafts.
 */
export async function createSitePageAction(
  siteSlug: string,
  input: CreateSitePageInput
): Promise<DraftMutationResult> {
  const blocked = sitePageFilesystemMutationBlockedReason();
  if (blocked) {
    return { ok: false, error: blocked };
  }

  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishSite(email, siteSlug)) {
    forbidden();
  }

  if (!isSafeSlug(siteSlug)) {
    return { ok: false, error: "Invalid site slug." };
  }

  try {
    loadSite(siteSlug);
  } catch {
    return { ok: false, error: "Site not found." };
  }

  const result = createSitePageOnDisk(findCollectionItem("sites", siteSlug)?.root.dir ?? process.cwd(), siteSlug, {
    title: input.title,
    slug: input.slug,
    addToNavigation: Boolean(input.addToNavigation),
  });
  invalidateAssetIndex("sites", siteSlug);
  return result;
}

export async function deleteSitePageAction(
  siteSlug: string,
  pageSlug: string
): Promise<DraftMutationResult> {
  const blocked = sitePageFilesystemMutationBlockedReason();
  if (blocked) {
    return { ok: false, error: blocked };
  }

  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishSite(email, siteSlug)) {
    forbidden();
  }

  if (!isSafeSlug(siteSlug)) {
    return { ok: false, error: "Invalid site slug." };
  }

  try {
    loadSite(siteSlug);
  } catch {
    return { ok: false, error: "Site not found." };
  }

  const result = deleteSitePageOnDisk(findCollectionItem("sites", siteSlug)?.root.dir ?? process.cwd(), siteSlug, pageSlug);
  invalidateAssetIndex("sites", siteSlug);
  return result;
}
