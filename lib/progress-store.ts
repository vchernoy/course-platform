import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { parseProgress, progressPatch, type Progress } from "@/lib/progress";
import { patchState, readState, type StateValues } from "@/lib/user-state";

/**
 * The signed-in person's progress and self-test results, read once per request (one Redis call;
 * lib/user-state.ts). {} when signed out.
 */
export const currentLearningState = cache(async (): Promise<StateValues> => {
  const user = await currentUser();
  return user ? readState(user, ["progress", "selftests"]) : {};
});

/** The signed-in person's progress; {} when signed out. */
export const currentProgress = cache(async (): Promise<Progress> => parseProgress((await currentLearningState()).progress));

/** Marks one page done or not for a Clerk user (see progressPatch for how the write stays safe). */
export async function savePageDone(userId: string, offering: string, page: string, done: boolean, pageSlugs: readonly string[]): Promise<void> {
  const user = await (await clerkClient()).users.getUser(userId);
  await patchState(user, "progress", (stored) => progressPatch(stored, offering, page, done, pageSlugs));
}
