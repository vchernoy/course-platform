import { timingSafeEqual } from "crypto";
import { sendAlert } from "@/lib/alerts";
import { checkEnrollmentsLive, liveCheckAlert, liveCheckMode } from "@/lib/enrollment-live-check";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Alerts the owner when a paid enrollment recorded in a users repository on GitHub has not reached
 * this deployment within 45 minutes (lib/enrollment-live-check.ts). Called daily by the Vercel
 * schedule (vercel.json) and, with ?mode=frequent, every 15 minutes by the redeploy workflow when it
 * has the CRON_SECRET secret. Bearer CRON_SECRET, like the other cron jobs. Counts and checkout ids
 * only; non-200 only for auth or configuration errors.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return Response.json({ ok: false, reason: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return new Response("Unauthorized", { status: 401 });
  const results = await checkEnrollmentsLive({ localSessions: (customer) => loadAllEnrollmentRecords(customer).map((r) => r.stripeSession) });
  const customers = results.map((r) =>
    "skipped" in r
      ? { customer: r.customer, skipped: r.skipped }
      : {
          customer: r.customer,
          listed: r.listed,
          pending: r.pending,
          overdue: r.overdue.length,
          ...(r.incompleteMonths ? { incompleteMonths: r.incompleteMonths } : {}),
          ...(r.unchecked ? { unchecked: r.unchecked } : {}),
          ...(r.error ? { error: r.error } : {}),
        }
  );
  for (const c of customers) console.info(`[enrollments-live] ${JSON.stringify(c)}`);
  const mode = liveCheckMode(new URL(request.url).searchParams.get("mode"));
  const alert = liveCheckAlert(results, mode);
  if (alert) await sendAlert(alert);
  // The check ran: 200 even with overdue payments (they are alerted and reported in the body).
  return Response.json({ ok: true, mode, alerted: Boolean(alert), customers });
}
