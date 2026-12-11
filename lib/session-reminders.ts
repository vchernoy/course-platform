/**
 * "Tomorrow: live session" emails (#62). Once a day (Vercel Schedules → /api/cron/session-reminders) the
 * platform emails every enrolled student of an offering with `liveReminders: true` about each live
 * session that starts 12–36 hours later, so with one run a day every session gets exactly one
 * reminder, the day before. Sent through Resend (RESEND_API_KEY); nothing is sent without it.
 *
 * The email has the date and times, the topics and a link to the lesson page; never the Zoom link
 * (emails get forwarded): students sign in to see it there, next to "Add to calendar".
 */
import { createHash } from "crypto";
import { sendViaResend, type BudgetStore } from "@/lib/email-budget";
import { releaseState, type ReleaseFields } from "@/lib/offering-release";
import { SESSION_ZONES, sessionDate, sessionTimeRange, type LiveSession } from "@/lib/live-sessions";
import { normalizeEmail, studentAllowsOffering, todayUtc, type StudentsConfig } from "@/lib/students";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

export const WINDOW_START_MS = 12 * 3600_000;
export const WINDOW_END_MS = 36 * 3600_000;
/** Between sends: Resend allows a few requests a second by default. */
const PAUSE_MS = 600;
/** One request at most this long, and never past the run's deadline. */
const REQUEST_TIMEOUT_MS = 10_000;

export type ReminderOffering = {
  slug: string;
  title: string;
  liveReminders?: boolean;
  modules: readonly (ReleaseFields & { slug: string; title: string; live?: LiveSession; lessons: readonly (ReleaseFields & { slug: string })[] })[];
};

/** `firstPage`: the module's first page a student can open now; none means the link goes to the offering overview. */
/** `day`: the session's day relative to the run, by calendar date in the course's zone (PT). */
export type PlannedReminder = { offering: string; offeringTitle: string; moduleSlug: string; title: string; firstPage?: string; live: LiveSession; day: "today" | "tomorrow" | "later" };

function zoneDay(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SESSION_ZONES[0]!.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  return Date.parse(`${parts}T00:00:00Z`) / 86_400_000;
}

/** "today" / "tomorrow" / "later" for a session, by calendar date in the course's zone. */
export function relativeDay(startMs: number, nowMs: number): PlannedReminder["day"] {
  const d = zoneDay(startMs) - zoneDay(nowMs);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : "later";
}

/** Sessions of opted-in offerings that start 12–36 h after `nowMs` (drafts left out). */
export function remindersDue(offerings: readonly ReminderOffering[], nowMs: number): PlannedReminder[] {
  const out: PlannedReminder[] = [];
  for (const o of offerings) {
    if (!o.liveReminders) continue;
    for (const m of o.modules) {
      if (m.draft || !m.live) continue;
      const lead = m.live.startMs - nowMs;
      if (lead >= WINDOW_START_MS && lead < WINDOW_END_MS) {
        out.push({ offering: o.slug, offeringTitle: o.title, moduleSlug: m.slug, title: m.title, firstPage: m.lessons.find((l) => releaseState(m, l, nowMs).state === "open")?.slug, live: m.live, day: relativeDay(m.live.startMs, nowMs) });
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
    `Reminder: the live session "${r.title}" of ${r.offeringTitle} is ${r.day === "later" ? "on" : `${r.day},`} ${sessionDate(r.live)}.`,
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
  return { subject: `${r.day === "today" ? "Today" : r.day === "tomorrow" ? "Tomorrow" : sessionDate(r.live)}: ${r.title} · ${r.offeringTitle}`, text, html };
}

/**
 * Sends the reminder to each recipient, one email per person (nobody sees the others) and one request
 * each, paced under Resend's rate limit. Each request's idempotency key is a hash of exactly that
 * email, so a rerun within 24 h skips everyone already sent, still reaches people enrolled since, and
 * sends anew only when the email itself changed (e.g. its lesson link). Stops at `deadlineMs` (the
 * function's time limit) and counts the rest as `skipped`, so the caller can alert. Reminders are
 * "normal" priority in the daily email budget (lib/email-budget.ts): once the budget says no, the
 * rest are counted as `budget` and not tried (the count only grows during the day). Returns how many
 * Resend accepted. Never throws; logs no addresses.
 */
export async function sendReminder(
  r: PlannedReminder,
  recipients: readonly string[],
  sender: { from: string; replyTo: string },
  opts: { apiKey: string; siteOrigin: string; fetch?: Fetch; pauseMs?: number; deadlineMs?: number; now?: () => number; env?: Env; store?: BudgetStore | null }
): Promise<{ sent: number; failed: number; skipped: number; budget: number }> {
  const mail = composeReminder(r, opts.siteOrigin);
  const pause = opts.pauseMs ?? PAUSE_MS;
  let sent = 0;
  let failed = 0;
  const now = opts.now ?? Date.now;
  for (const [i, to] of recipients.entries()) {
    if (opts.deadlineMs !== undefined && now() + pause >= opts.deadlineMs) return { sent, failed, skipped: recipients.length - i, budget: 0 };
    if (i > 0 && pause > 0) await new Promise((res) => setTimeout(res, pause));
    const payload = { from: sender.from, to: [to], reply_to: sender.replyTo, subject: mail.subject, text: mail.text, html: mail.html };
    const body = JSON.stringify(payload);
    const timeout = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, opts.deadlineMs === undefined ? REQUEST_TIMEOUT_MS : opts.deadlineMs - now()));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await sendViaResend(payload, {
        apiKey: opts.apiKey,
        priority: "normal",
        env: opts.env,
        fetch: opts.fetch,
        store: opts.store,
        now,
        signal: ctrl.signal,
        headers: { "idempotency-key": `reminder-${createHash("sha256").update(body).digest("hex").slice(0, 40)}` },
        label: "reminders",
      });
      if (res === "skipped-budget") return { sent, failed, skipped: 0, budget: recipients.length - i };
      if (res.ok) sent++;
      else {
        failed++;
        console.error(`[reminders] ${r.offering}/${r.moduleSlug}: Resend answered HTTP ${res.status}`);
      }
    } catch (e) {
      failed++;
      console.error(`[reminders] ${r.offering}/${r.moduleSlug}: ${e instanceof Error ? e.name : "error"}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { sent, failed, skipped: 0, budget: 0 };
}
