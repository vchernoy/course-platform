import { timingSafeEqual } from "crypto";
import { sendAlert } from "@/lib/alerts";
import { courseLogStore } from "@/lib/course-log";
import { refreshLogExpiry, type ExpiryResult } from "@/lib/course-log-expiry";
import { HOLD_DAYS, LOG_BRANCH } from "@/lib/log-branch";
import { logErrorText } from "@/lib/log-error";
import { allClerkUsers, sweepClerkUsers, userStateStore } from "@/lib/user-state";
import { backupUserState } from "@/lib/user-state-backup";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Daily (vercel.json): migrates every Clerk user's state not yet in Redis, sets when each course log
 * is deleted from today's access (lib/course-log-expiry.ts), then writes each customer's dated copies
 * to the branch `student-log` of its private users repository (lib/user-state-backup.ts, docs/user-state.md). Bearer CRON_SECRET, like the other cron jobs.
 * Counts only, never emails; non-200 only for auth or configuration errors. A failed customer is
 * alerted and reported in the body, and so is a copy much smaller than one still kept.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return Response.json({ ok: false, reason: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return new Response("Unauthorized", { status: 401 });
  const store = userStateStore();
  if (!store) return Response.json({ ok: true, skipped: "Redis is not configured (student state is in Clerk)" });

  let sweep: { migrated: number; failed: number; clerkOnly: number } | { error: string };
  try {
    const s = await sweepClerkUsers(store, await allClerkUsers());
    sweep = { migrated: s.migrated, failed: s.failed, clerkOnly: s.clerkOnly.length };
  } catch (e) {
    sweep = { error: logErrorText(e) };
  }
  console.info(`[user-state-backup] sweep ${JSON.stringify(sweep)}`);

  // Before the copy, so a log whose year is over isn't copied once more.
  const courseLog = courseLogStore();
  let expiry: ExpiryResult | { error: string } | undefined;
  if (courseLog) {
    try {
      expiry = await refreshLogExpiry(courseLog);
    } catch (e) {
      expiry = { error: logErrorText(e) };
    }
    console.info(`[course-log] expiry ${JSON.stringify(expiry)}`);
  }

  let customers: Awaited<ReturnType<typeof backupUserState>>;
  try {
    customers = await backupUserState(store, { courseLog });
  } catch (e) {
    const error = logErrorText(e);
    await sendAlert({ title: "Student state backup failed", details: { Error: error } });
    return Response.json({ ok: false, sweep, error });
  }
  for (const c of customers) console.info(`[user-state-backup] ${JSON.stringify(c)}`);
  const shrunk = customers.filter((c) => c.shrunk?.length);
  if (shrunk.length) {
    await sendAlert({
      title: "Student state backup is much smaller than before",
      details: {
        Customers: shrunk.map((c) => `${c.customer}: ${c.shrunk!.join(", ")}`).join("; "),
        "What it means": "Redis may have lost data (an emptied or replaced database). If students or courses were removed on purpose, ignore this: it stops within 30 days, or as soon as you delete the larger files.",
        "What to do": `The larger copies of the last days are still on the branch ${LOG_BRANCH} of the users repository. The last good one stays until the size recovers, at most ${HOLD_DAYS} days after its date. Restore it before that: docs/user-state.md, "Restoring".`,
      },
    });
  }
  const failed = customers.filter((c) => c.error);
  const sweepFailed = "error" in sweep || sweep.failed > 0;
  const expiryProblem = expiry && ("error" in expiry ? expiry.error : expiry.unreadable.length ? `access data of ${expiry.unreadable.join(", ")} can't be read; their course logs are kept meanwhile` : undefined);
  if (failed.length || sweepFailed || expiryProblem) {
    await sendAlert({
      title: "Student state backup incomplete",
      details: {
        Customers: failed.map((c) => `${c.customer}: ${c.error}`).join("; ") || undefined,
        Migration: sweepFailed ? JSON.stringify(sweep) : undefined,
        "Course log": expiryProblem,
        "What happens": "Everything is still in Redis; only the copy in the users repository of what is named here is older. The next run tries again.",
      },
    });
  }
  return Response.json({ ok: failed.length === 0 && !sweepFailed && !expiryProblem, sweep, ...(expiry ? { courseLog: expiry } : {}), customers });
}
