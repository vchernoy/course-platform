import { createDraftRepository } from "@/lib/drafts";
import type { DraftRepository, DraftTarget } from "@/lib/drafts/types";

/**
 * Removes every admin's draft of a page that was just deleted: there is no page left to open them on,
 * and a new page with the same slug would show an old draft. The page is gone already, so a failure
 * is only logged.
 */
export async function deleteOrphanDrafts(target: DraftTarget, authors: readonly string[], repo?: DraftRepository): Promise<void> {
  try {
    const drafts = repo ?? createDraftRepository();
    const results = await Promise.allSettled(authors.map((author) => drafts.deleteDraft(target, author)));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) console.error(`[drafts] ${target.parentSlug}/${target.pageOrLessonSlug}: ${failed} draft(s) of a deleted page could not be removed`);
  } catch (e) {
    console.error(`[drafts] ${target.parentSlug}/${target.pageOrLessonSlug}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
