import { timingSafeEqual } from "crypto";
import { sendAlert } from "@/lib/alerts";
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
 * Daily (vercel.json): migrates every Clerk user's state not yet in Redis, then writes each
 * customer's `user-state/backup.json` to its private users repository when it changed
 * (lib/user-state-backup.ts, docs/user-state.md). Bearer CRON_SECRET, like the other cron jobs.
 * Counts only, never emails; non-200 only for auth or configuration errors. A failed customer is
 * alerted and reported in the body.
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
    sweep = { error: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
  }
  console.info(`[user-state-backup] sweep ${JSON.stringify(sweep)}`);

  let customers: Awaited<ReturnType<typeof backupUserState>>;
  try {
    customers = await backupUserState(store);
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    await sendAlert({ title: "Student state backup failed", details: { Error: error } });
    return Response.json({ ok: false, sweep, error });
  }
  for (const c of customers) console.info(`[user-state-backup] ${JSON.stringify(c)}`);
  const failed = customers.filter((c) => c.error);
  const sweepFailed = "error" in sweep || sweep.failed > 0;
  if (failed.length || sweepFailed) {
    await sendAlert({
      title: "Student state backup incomplete",
      details: {
        Customers: failed.map((c) => `${c.customer}: ${c.error}`).join("; ") || undefined,
        Migration: sweepFailed ? JSON.stringify(sweep) : undefined,
        "What happens": "Student state is still in Redis; the backup in the users repository is older. The next run tries again.",
      },
    });
  }
  return Response.json({ ok: failed.length === 0 && !sweepFailed, sweep, customers });
}
