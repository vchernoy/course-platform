/**
 * "Tomorrow: live session" emails (#62). Once a day (Vercel Cron → /api/cron/session-reminders) the
 * platform emails every enrolled student of an offering with `liveReminders: true` about each live
 * session that starts 12–36 hours later, so with one run a day every session gets exactly one
 * reminder, the day before. Sent through Resend (RESEND_API_KEY); nothing is sent without it.
 *
 * The email has the date and times, the topics and a link to the lesson page; never the Zoom link
 * (emails get forwarded): students sign in to see it there, next to "Add to calendar".
 */
import { releaseState, type ReleaseFields } from "@/lib/offering-release";
import { SESSION_ZONES, sessionDate, sessionTimeRange, type LiveSession } from "@/lib/live-sessions";
import { normalizeEmail, studentAllowsOffering, todayUtc, type StudentsConfig } from "@/lib/students";

type Fetch = typeof fetch;

export const WINDOW_START_MS = 12 * 3600_000;
export const WINDOW_END_MS = 36 * 3600_000;
const BATCH = 100; // Resend's batch limit

export type ReminderOffering = {
  slug: string;
  title: string;
  liveReminders?: boolean;
  modules: readonly (ReleaseFields & { slug: string; title: string; live?: LiveSession; lessons: readonly (ReleaseFields & { slug: string })[] })[];
};

/** `firstPage`: the module's first page a student can open now; none means the link goes to the offering overview. */
export type PlannedReminder = { offering: string; offeringTitle: string; moduleSlug: string; title: string; firstPage?: string; live: LiveSession };

/** Sessions of opted-in offerings that start 12–36 h after `nowMs` (drafts left out). */
export function remindersDue(offerings: readonly ReminderOffering[], nowMs: number): PlannedReminder[] {
  const out: PlannedReminder[] = [];
  for (const o of offerings) {
    if (!o.liveReminders) continue;
    for (const m of o.modules) {
      if (m.draft || !m.live) continue;
      const lead = m.live.startMs - nowMs;
      if (lead >= WINDOW_START_MS && lead < WINDOW_END_MS) {
        out.push({ offering: o.slug, offeringTitle: o.title, moduleSlug: m.slug, title: m.title, firstPage: m.lessons.find((l) => releaseState(m, l, nowMs).state === "open")?.slug, live: m.live });
      }
    }
  }
  return out;
}

/** Addresses that can't receive mail (samples and QA accounts), never emailed. */
export function isUndeliverable(email: string): boolean {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return /(^|\.)(example\.(com|org|net)|test|invalid|localhost)$/.test(domain);
}

/** Everyone with access to the offering today (students.yaml and paid records), deliverable only. */
export function reminderRecipients(config: StudentsConfig, offeringSlug: string, nowMs: number): string[] {
  const today = todayUtc(new Date(nowMs));
  const out = new Set<string>();
  for (const s of config.students) {
    const e = normalizeEmail(s.email);
    if (!isUndeliverable(e) && studentAllowsOffering(config, e, offeringSlug, today)) out.add(e);
  }
  return [...out].sort();
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function composeReminder(r: PlannedReminder, siteOrigin: string): { subject: string; text: string; html: string } {
  const page = `${siteOrigin}/offerings/${r.offering}${r.firstPage ? `/${r.firstPage}` : ""}`;
  const times = SESSION_ZONES.map((z) => `${sessionTimeRange(r.live, z.timeZone)} ${z.label}`).join(" · ");
  const paragraphs = [
    `Reminder: the live session "${r.title}" of ${r.offeringTitle} is tomorrow, ${sessionDate(r.live)}.`,
    times,
    ...(r.live.topics.length ? [`Topics: ${r.live.topics.join(", ")}`] : []),
    r.firstPage
      ? `The Zoom link is on the lesson page (sign in with the email you enrolled with):\n${page}`
      : `The Zoom link will be on the lesson page once it opens. The course (sign in with the email you enrolled with):\n${page}`,
    "See you there!",
  ];
  const text = paragraphs.join("\n\n") + "\n";
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#18181b;max-width:560px">` +
    paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>").replace(escapeHtml(page), `<a href="${escapeHtml(page)}">${escapeHtml(page)}</a>`)}</p>`).join("") +
    `</div>`;
  return { subject: `Tomorrow: ${r.title} · ${r.offeringTitle}`, text, html };
}

/**
 * Sends one reminder to each recipient (one email per person, so nobody sees the others), in
 * batches of 100. Returns how many emails Resend accepted. Never throws; logs no addresses.
 */
export async function sendReminder(
  r: PlannedReminder,
  recipients: readonly string[],
  sender: { from: string; replyTo: string },
  opts: { apiKey: string; siteOrigin: string; fetch?: Fetch }
): Promise<{ sent: number; failed: number }> {
  const mail = composeReminder(r, opts.siteOrigin);
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < recipients.length; i += BATCH) {
    const chunk = recipients.slice(i, i + BATCH);
    const body = chunk.map((to) => ({ from: sender.from, to: [to], reply_to: sender.replyTo, subject: mail.subject, text: mail.text, html: mail.html }));
    try {
      const res = await (opts.fetch ?? fetch)("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          "content-type": "application/json",
          // Resend drops a repeated batch with the same key for 24 h: a retried run sends nothing twice.
          "idempotency-key": `reminder-${r.offering}-${r.moduleSlug}-${r.live.startMs}-${i}`,
        },
        body: JSON.stringify(body),
      });
      if (res.ok) sent += chunk.length;
      else {
        failed += chunk.length;
        console.error(`[reminders] ${r.offering}/${r.moduleSlug}: Resend answered HTTP ${res.status}`);
      }
    } catch (e) {
      failed += chunk.length;
      console.error(`[reminders] ${r.offering}/${r.moduleSlug}: ${e instanceof Error ? e.name : "error"}`);
    }
  }
  return { sent, failed };
}
