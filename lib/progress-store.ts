import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { fullPatch, pagePatch, pagesOf, parseProgress, PROGRESS_BUDGET_BYTES, storedBytes, withPage, type Progress } from "@/lib/progress";

/** The signed-in person's progress (from the Clerk user the request already loads); {} when signed out. */
export const currentProgress = cache(async (): Promise<Progress> => {
  const user = await currentUser();
  return parseProgress((user?.privateMetadata as Record<string, unknown> | undefined)?.progress);
});

/**
 * Marks one page done or not for a Clerk user. Normally sends only that page's key, which Clerk
 * deep-merges, so saves from two tabs can't erase each other. Only when progress would outgrow its
 * byte budget does it rewrite the whole value, trimmed (lib/progress.ts).
 */
export async function savePageDone(userId: string, offering: string, page: string, done: boolean, pageSlugs: readonly string[]): Promise<void> {
  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  const stored = (user.privateMetadata as Record<string, unknown> | undefined)?.progress;
  const current = parseProgress(stored);
  const grown = { ...current, [offering]: [...new Set([...pagesOf(current, offering), ...(done ? [page] : [])])] };
  const patch = !done || storedBytes(grown) <= PROGRESS_BUDGET_BYTES ? pagePatch(offering, page, done) : fullPatch(stored, withPage(current, offering, page, done, pageSlugs));
  await clerk.users.updateUserMetadata(userId, { privateMetadata: { progress: patch } });
}
