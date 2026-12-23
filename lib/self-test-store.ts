import { clerkClient } from "@clerk/nextjs/server";
import { cache } from "react";
import { currentLearningState } from "@/lib/progress-store";
import { parseSelfTestResults, selfTestBudget, withResult, type SelfTestResult, type SelfTestResults } from "@/lib/self-test-results";
import { everyonesState, patchState, stateBackend } from "@/lib/user-state";

/** The signed-in person's saved self-test results; {} when signed out. */
export const currentSelfTestResults = cache(async (): Promise<SelfTestResults> => parseSelfTestResults((await currentLearningState()).selftests));

export async function saveSelfTestResult(userId: string, offering: string, id: string, result: SelfTestResult): Promise<void> {
  const user = await (await clerkClient()).users.getUser(userId);
  // The limit of the store patchState writes this person's state to.
  const budget = selfTestBudget(stateBackend(user));
  await patchState(user, "selftests", (stored) => withResult(stored, offering, id, result, budget));
}

/** Every person's saved results (for the owners' report); at most `max` people. */
export async function allSelfTestResults(max = 5000): Promise<SelfTestResults[]> {
  const out: SelfTestResults[] = [];
  for (const p of await everyonesState(["selftests"], { max })) {
    const r = parseSelfTestResults(p.values.selftests);
    if (Object.keys(r).length) out.push(r);
  }
  return out;
}
