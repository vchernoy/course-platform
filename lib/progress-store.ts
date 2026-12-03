import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { parseProgress, progressPatch, type Progress } from "@/lib/progress";

/** The signed-in person's progress (from the Clerk user the request already loads); {} when signed out. */
export const currentProgress = cache(async (): Promise<Progress> => {
  const user = await currentUser();
  return parseProgress((user?.privateMetadata as Record<string, unknown> | undefined)?.progress);
});

/** Marks one page done or not for a Clerk user (see progressPatch for how the write stays safe). */
export async function savePageDone(userId: string, offering: string, page: string, done: boolean, pageSlugs: readonly string[]): Promise<void> {
  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  const stored = (user.privateMetadata as Record<string, unknown> | undefined)?.progress;
  await clerk.users.updateUserMetadata(userId, { privateMetadata: { progress: progressPatch(stored, offering, page, done, pageSlugs) } });
}
