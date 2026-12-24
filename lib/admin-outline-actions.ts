"use server";

import { canAdminPublishOffering } from "@/lib/admin-auth";
import { planOutline } from "@/lib/admin-outline";
import { invalidateAssetIndex } from "@/lib/asset-index";
import { getCurrentUserEmail } from "@/lib/authz";
import { findCollectionItem } from "@/lib/content-roots";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import { applyContentChanges, contentChangesBlockedReason, NEXT_DEPLOY_NOTE } from "@/lib/drafts/content-changes";
import { usableGitPublishTarget } from "@/lib/drafts/git-publish";
import { CHECK_FAILED_MSG } from "@/lib/drafts/publish-local";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import { loadLessonSource } from "@/lib/offerings";
import { parseOutline } from "@/lib/outline";
import { isSafeSlug } from "@/lib/slug";

/**
 * Saves a course's outline: new lessons and pages (always hidden), titles, what is hidden, the order.
 * It changes published files with no draft step, so it needs the publish right: owners of the course.
 * `hash`: the offering.yaml the browser's outline was made from (lib/admin-outline.ts loadOutline).
 */
export async function saveOutlineAction(offeringSlug: string, outline: unknown, hash: string): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) {
    return { ok: false, error: notAllowedMessage("outline") };
  }
  // The arguments come from a browser, so they may be anything, whatever their types say.
  if (typeof offeringSlug !== "string" || !isSafeSlug(offeringSlug)) return { ok: false, error: "Invalid course slug." };
  const blocked = contentChangesBlockedReason("offerings", offeringSlug);
  if (blocked) return { ok: false, error: blocked };
  const sent = parseOutline(outline);
  if (!sent || typeof hash !== "string") return { ok: false, error: "This isn't an outline. Reload the page and try again." };

  const plan = planOutline(offeringSlug, sent, hash);
  if (!plan.ok) return plan;

  // The content check a draft gets before it is published: for the new pages, and for the pages
  // students will be able to open now.
  const commits = usableGitPublishTarget(findCollectionItem("offerings", offeringSlug)!.dir).target !== null;
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const { checkLessonDraft } = await import("@/lib/drafts/publish-check");
    for (const { lesson, page, title } of [...plan.created, ...plan.opened]) {
      const file = `${lesson}/${page}.mdx`;
      const source = plan.changes.find((c) => c.path === file)?.after ?? loadLessonSource(offeringSlug, lesson, page);
      const checked = await checkLessonDraft({ offeringSlug, title, file, source, contentMayBeOlder: commits });
      if (checked.error) errors.push(`"${title}" (${file}):`, ...checked.found.errors.map((l) => `• ${l}`));
      else if (checked.warnings) warnings.push(checked.warnings);
    }
  } catch (e) {
    // A check that breaks says nothing about the pages: save, and say so.
    console.error(`[content] outline check: ${e instanceof Error ? e.message : String(e)}`);
    warnings.push(CHECK_FAILED_MSG);
  }
  if (errors.length) {
    return { ok: false, error: `Nothing was saved: a page that would open to students has mistakes. Correct and publish it first, or keep it hidden.\n${errors.join("\n")}` };
  }

  // No email in the commit message: repositories (and their history) may be shared.
  const message = `Change the outline of course ${offeringSlug} from the admin\n\n${plan.summary.map((l) => `- ${l}`).join("\n")}\n`;
  const result = await applyContentChanges("offerings", offeringSlug, plan.changes, message);
  if (!result.ok) return result;
  invalidateAssetIndex("offerings", offeringSlug);
  return {
    ok: true,
    message: result.live === "now" ? "The outline was saved." : `The outline was saved. ${NEXT_DEPLOY_NOTE}`,
    ...(warnings.length ? { warnings: warnings.join("\n\n") } : {}),
  };
}
