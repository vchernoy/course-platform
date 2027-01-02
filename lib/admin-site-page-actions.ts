"use server";

import { invalidateAssetIndex } from "@/lib/asset-index";
import { findCollectionItem } from "@/lib/content-roots";
import { canAdminPublishSite, siteDraftAuthors } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import {
  planCreateSitePage,
  planDeleteSitePage,
  planHideSitePage,
  type CreateSitePageInput,
} from "@/lib/admin-site-page-crud";
import { notLoadedText } from "@/lib/content-file-problem";
import { usableGitPublishTarget } from "@/lib/drafts/git-publish";
import { deleteOrphanDrafts } from "@/lib/drafts/orphan-drafts";
import { applyContentChanges, contentChangesBlockedReason, NEXT_DEPLOY_NOTE, type ContentPlan } from "@/lib/drafts/content-changes";
import { CHECK_FAILED_MSG } from "@/lib/drafts/publish-local";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import type { PublishCheckResult } from "@/lib/drafts/publish-check";
import { loadSite, loadSitePageSource } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

/*
 * Creating, hiding and deleting pages changes published files directly (no draft step), so it needs
 * the publish right: site owners only (#118). Editors work through drafts. Anyone else gets a
 * refusal as an answer, before anything is read or written.
 */

type Prepared = { ok: true; root: string; commits: boolean } | { ok: false; error: string };

/**
 * What every action here needs after the caller's rights are checked: a site that loads and can be
 * changed. The arguments come from a browser, so they may be anything, whatever their types say.
 */
function prepare(siteSlug: unknown, pageSlug: unknown): Prepared {
  if (typeof siteSlug !== "string" || !isSafeSlug(siteSlug)) return { ok: false, error: "Invalid site slug." };
  if (typeof pageSlug !== "string") return { ok: false, error: "Invalid page slug." };
  const blocked = contentChangesBlockedReason("sites", siteSlug);
  if (blocked) return { ok: false, error: blocked };
  try {
    loadSite(siteSlug);
  } catch {
    return { ok: false, error: notLoadedText("sites", siteSlug) };
  }
  const item = findCollectionItem("sites", siteSlug)!;
  return { ok: true, root: item.root.dir, commits: usableGitPublishTarget(item.dir).target !== null };
}

async function apply(siteSlug: string, plan: ContentPlan, commit: string, done: string): Promise<DraftMutationResult> {
  if (!plan.ok) return plan;
  // No email in the commit message: repositories (and their history) may be shared.
  const result = await applyContentChanges("sites", siteSlug, plan.changes, `${commit} from the admin`);
  if (!result.ok) return result;
  invalidateAssetIndex("sites", siteSlug);
  return { ok: true, message: result.live === "now" ? done : `${done} ${NEXT_DEPLOY_NOTE}` };
}

/** The same content check a draft gets before it is published. One that breaks says nothing about the page. */
async function check(siteSlug: string, pageSlug: string, source: string, contentMayBeOlder: boolean): Promise<Pick<PublishCheckResult, "error" | "warnings" | "found">> {
  try {
    return await (await import("@/lib/drafts/publish-check")).checkSitePageDraft({ siteSlug, pageSlug, source, contentMayBeOlder });
  } catch (e) {
    console.error(`[content] page check: ${e instanceof Error ? e.message : String(e)}`);
    return { error: null, warnings: CHECK_FAILED_MSG, found: { errors: [], warnings: [] } };
  }
}

/** A new page: its file and its entry in site.yaml, hidden from visitors until an owner opens it. */
export async function createSitePageAction(siteSlug: string, input: CreateSitePageInput): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishSite(email, siteSlug)) {
    return { ok: false, error: notAllowedMessage("sitePages") };
  }
  const site = prepare(siteSlug, input?.slug);
  if (!site.ok) return site;
  const plan = planCreateSitePage(site.root, siteSlug, {
    title: input?.title,
    slug: input?.slug,
    addToNavigation: Boolean(input?.addToNavigation),
  });
  if (!plan.ok) return plan;
  const slug = input.slug.trim();
  const { found } = await check(siteSlug, slug, plan.changes[0]!.after!, site.commits);
  if (found.errors.length) return { ok: false, error: `This title doesn't work as a page heading. Nothing was created. ${found.errors.join(" ")}` };
  return apply(siteSlug, plan, `Create page ${siteSlug}/${slug} (hidden)`, `Page "${slug}" was created. It is hidden: only the site's team can see it until you open it.`);
}

/** Hides a page from visitors (`draft: true` in site.yaml), or opens it after the content check. */
export async function hideSitePageAction(siteSlug: string, pageSlug: string, hidden: boolean): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishSite(email, siteSlug)) {
    return { ok: false, error: notAllowedMessage("sitePages") };
  }
  const site = prepare(siteSlug, pageSlug);
  if (!site.ok) return site;
  if (typeof hidden !== "boolean") return { ok: false, error: "Say whether to hide or open the page." };
  const plan = planHideSitePage(site.root, siteSlug, pageSlug, hidden);
  if (!plan.ok) return plan;
  if (hidden) return apply(siteSlug, plan, `Hide page ${siteSlug}/${pageSlug}`, `Page "${pageSlug}" is hidden: only the site's team can see it.`);
  const { found, warnings } = await check(siteSlug, pageSlug, loadSitePageSource(siteSlug, pageSlug), site.commits);
  if (found.errors.length) {
    return { ok: false, error: `The page stays hidden: the content check found mistakes. Correct them, publish the page, then open it.\n${found.errors.map((l) => `• ${l}`).join("\n")}` };
  }
  const result = await apply(siteSlug, plan, `Open page ${siteSlug}/${pageSlug}`, `Page "${pageSlug}" is no longer hidden.`);
  return result.ok && warnings ? { ...result, warnings } : result;
}

/** Deletes a page's file and what names it in site.yaml, then the drafts of it. */
export async function deleteSitePageAction(siteSlug: string, pageSlug: string): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishSite(email, siteSlug)) {
    return { ok: false, error: notAllowedMessage("sitePages") };
  }
  const site = prepare(siteSlug, pageSlug);
  if (!site.ok) return site;
  const result = await apply(siteSlug, planDeleteSitePage(site.root, siteSlug, pageSlug), `Delete page ${siteSlug}/${pageSlug}`, `Page "${pageSlug}" was deleted.`);
  if (result.ok) await deleteOrphanDrafts({ kind: "sitePage", parentSlug: siteSlug, pageOrLessonSlug: pageSlug }, siteDraftAuthors(siteSlug));
  return result;
}
