import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { parseSelfTestResults, withResult, type SelfTestResult, type SelfTestResults } from "@/lib/self-test-results";

/** The signed-in person's saved self-test results; {} when signed out. */
export const currentSelfTestResults = cache(async (): Promise<SelfTestResults> => {
  const user = await currentUser();
  return parseSelfTestResults((user?.privateMetadata as Record<string, unknown> | undefined)?.selftests);
});

export async function saveSelfTestResult(userId: string, offering: string, id: string, result: SelfTestResult): Promise<void> {
  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  const stored = (user.privateMetadata as Record<string, unknown> | undefined)?.selftests;
  await clerk.users.updateUserMetadata(userId, { privateMetadata: { selftests: withResult(stored, offering, id, result) } });
}

/** Every user's saved results (for the owners' report); at most `max` users, newest first. */
export async function allSelfTestResults(max = 5000): Promise<SelfTestResults[]> {
  const clerk = await clerkClient();
  const out: SelfTestResults[] = [];
  for (let offset = 0; offset < max; offset += 500) {
    const page = await clerk.users.getUserList({ limit: 500, offset, orderBy: "-created_at" });
    for (const u of page.data) {
      const r = parseSelfTestResults((u.privateMetadata as Record<string, unknown> | undefined)?.selftests);
      if (Object.keys(r).length) out.push(r);
    }
    if (page.data.length < 500) break;
  }
  return out;
}
