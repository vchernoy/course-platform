import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { parseProgress, progressPatch, withPage, type Progress } from "@/lib/progress";

/** The signed-in person's progress (from the Clerk user the request already loads); {} when signed out. */
export const currentProgress = cache(async (): Promise<Progress> => {
  const user = await currentUser();
  return parseProgress((user?.privateMetadata as Record<string, unknown> | undefined)?.progress);
});

/** Marks one page done or not for a Clerk user: reads the latest stored progress, then writes it back. */
export async function savePageDone(userId: string, offering: string, page: string, done: boolean, pageSlugs: readonly string[]): Promise<Progress> {
  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  const stored = (user.privateMetadata as Record<string, unknown> | undefined)?.progress;
  const next = withPage(parseProgress(stored), offering, page, done, pageSlugs);
  await clerk.users.updateUserMetadata(userId, { privateMetadata: { progress: progressPatch(stored, next) } });
  return next;
}
