import { timingSafeEqual } from "crypto";
import { sendAlert } from "@/lib/alerts";
import { checkEnrollmentsLive, liveCheckAlert } from "@/lib/enrollment-live-check";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Every 30 minutes (vercel.json schedules): alerts the owner when a paid enrollment recorded in a
 * users repository on GitHub has not reached this deployment within 45 minutes
 * (lib/enrollment-live-check.ts). Bearer CRON_SECRET, like the other cron jobs. Counts and checkout
 * ids only.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return Response.json({ ok: false, reason: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return new Response("Unauthorized", { status: 401 });
  const results = await checkEnrollmentsLive({ localSessions: (customer) => loadAllEnrollmentRecords(customer).map((r) => r.stripeSession) });
  const customers = results.map((r) =>
    "skipped" in r
      ? { customer: r.customer, skipped: r.skipped }
      : { customer: r.customer, listed: r.listed, pending: r.pending, overdue: r.overdue.length, ...(r.error ? { error: r.error } : {}) }
  );
  for (const c of customers) console.info(`[enrollments-live] ${JSON.stringify(c)}`);
  const alert = liveCheckAlert(results);
  if (alert) await sendAlert(alert);
  const ok = results.every((r) => "skipped" in r || (!r.error && r.overdue.length === 0));
  return Response.json({ ok, alerted: Boolean(alert), customers });
}
