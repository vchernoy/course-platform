import { timingSafeEqual } from "crypto";
import { sendAlert } from "@/lib/alerts";
import { PLATFORM_URL } from "@/lib/brand";
import { customerOfOffering } from "@/lib/content-roots";
import { logErrorText } from "@/lib/log-error";
import { listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { reminderRecipients, remindersDue, sendReminder, type ReminderOffering } from "@/lib/session-reminders";
import { loadStudentsForCustomer } from "@/lib/students";
import { welcomeSender } from "@/lib/welcome-email";

export const runtime = "nodejs";
// Sends are paced (lib/session-reminders.ts): about 100 emails a minute, so one run sends up to
// ~450; past the time budget the rest are reported (alert) rather than cut off mid-send.
export const maxDuration = 300;
const BUDGET_MS = 270_000;

/**
 * Daily job (vercel.json schedules): reminder emails for live sessions 12–36 h ahead (lib/session-reminders.ts).
 * Vercel Schedules call it with `Authorization: Bearer $CRON_SECRET`; anything else gets 401. Without
 * CRON_SECRET or RESEND_API_KEY it does nothing. Answers with counts only.
 */
function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return Response.json({ ok: false, reason: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return new Response("Unauthorized", { status: 401 });
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return Response.json({ ok: true, skipped: "RESEND_API_KEY is not set", sessions: 0 });

  const nowMs = Date.now();
  const deadlineMs = nowMs + BUDGET_MS;
  const offerings: ReminderOffering[] = [];
  for (const slug of listOfferingSlugs()) {
    try {
      const o = loadOffering(slug);
      // A draft or not-yet-open offering (#73) sends nothing: students can't open it.
      if (o.liveReminders && offeringReleased(o)) offerings.push({ slug, title: o.title, liveReminders: true, modules: o.modules });
    } catch (e) {
      console.error(`[reminders] ${slug}: ${logErrorText(e)}`);
    }
  }
  const due = remindersDue(offerings, nowMs);
  // Links in emails point at the platform's address in production, the request's elsewhere.
  const siteOrigin = process.env.VERCEL_ENV === "production" ? PLATFORM_URL : new URL(request.url).origin;
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let budget = 0;
  for (const r of due) {
    const customer = customerOfOffering(r.offering);
    if (!customer) continue;
    const recipients = reminderRecipients(loadStudentsForCustomer(customer), r.offering, nowMs);
    const result = await sendReminder(r, recipients, welcomeSender(customer), { apiKey, siteOrigin, deadlineMs });
    sent += result.sent;
    failed += result.failed;
    skipped += result.skipped;
    budget += result.budget;
    console.info(`[reminders] ${r.offering}/${r.moduleSlug}: ${result.sent} sent, ${result.failed} failed, ${result.skipped} not sent (time limit), ${result.budget} not sent (daily email budget)`);
  }
  // Not sent for the daily email budget: no alert of its own (lib/email-budget.ts already alerted).
  if (failed || skipped) {
    await sendAlert({
      title: "Session reminders not sent",
      details: { Failed: String(failed), "Not sent (time limit)": String(skipped), Sent: String(sent), "Not sent (daily email budget)": budget ? String(budget) : undefined, Sessions: due.map((d) => `${d.offering}/${d.moduleSlug}`).join(", ") },
    });
  }
  return Response.json({ ok: failed === 0 && skipped === 0, sessions: due.length, sent, failed, skipped, budget });
}
