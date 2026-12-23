import { after } from "next/server";
import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { lastPageOf, lastPagePatch } from "@/lib/last-page";
import type { ViewerLesson } from "@/lib/offering-release";
import { currentLastPages } from "@/lib/progress-store";
import { patchState } from "@/lib/user-state";

/**
 * On a lesson page: remember it as the last one this person opened in the course (#294).
 *
 * Cheap: what is stored came with the page's own state read, so opening the same page again writes
 * nothing, and a write runs after the response (next/server `after`). Never for an editor viewing
 * the course as a student or visitor, nor for a page students can't open yet. It's only a bookmark,
 * so nothing here can fail the page, and a failed write is logged without an alert.
 */
export async function rememberLastPage(offering: string, lesson: ViewerLesson): Promise<void> {
  try {
    if (lesson.release) return;
    const page = lesson.slug;
    if (lastPageOf(await currentLastPages(), offering) === page) return;
    if ((await viewAsFor(await getCurrentUserEmail(), offering)) !== null) return;
    // Request APIs can't be used inside `after` in a page: read the user and make the client now.
    const user = await currentUser();
    if (!user) return;
    const clerk = await clerkClient();
    after(async () => {
      try {
        await patchState(user, "lastPages", (stored) => lastPagePatch(stored, offering, page), {
          alert: false,
          updateClerk: async (id, privateMetadata) => void (await clerk.users.updateUserMetadata(id, { privateMetadata })),
        });
      } catch (e) {
        console.error(`[last-page] ${offering}: ${e instanceof Error ? e.message : "save failed"}`);
      }
    });
  } catch (e) {
    console.error(`[last-page] ${offering}: ${e instanceof Error ? e.message : "not remembered"}`);
  }
}
