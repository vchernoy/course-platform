/**
 * "You're enrolled" email right after a payment is recorded (#62): the course link, how to sign in,
 * the next live session and the access period. Sent through Resend (RESEND_API_KEY); without a key
 * nothing is sent and the buyer still gets Stripe's receipt and the thanks page. Never throws.
 *
 *   EMAIL_FROM_<CUSTOMER>      sender, e.g. EMAIL_FROM_VCHERNOY="invest4every1 <hello@activepress.app>"
 *                              (default: ActivePress <hello@activepress.app>); its domain must be
 *                              verified in Resend
 *   EMAIL_REPLY_TO_<CUSTOMER>  where replies go (default support@activepress.app)
 *
 * Optional `content/offerings/<slug>/welcome.txt`: your own words (any language), put at the top of
 * the email. Plain text; blank lines separate paragraphs.
 */
import fs from "node:fs";
import path from "node:path";
import { PLATFORM_DOMAIN, PLATFORM_NAME, PLATFORM_SUPPORT_EMAIL } from "@/lib/brand";
import { containedFileRealPath, offeringDir } from "@/lib/content-roots";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import { sendViaResend, type BudgetStore } from "@/lib/email-budget";
import { nextSession, SESSION_ZONES, sessionDate, sessionTimeRange, type LiveSession } from "@/lib/live-sessions";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export type WelcomeInput = {
  record: Pick<EnrollmentRecord, "email" | "name" | "offering" | "until">;
  offeringTitle: string;
  siteOrigin: string;
  /** Sessions that haven't ended are considered; drafts must already be left out. */
  modules: readonly { slug: string; title: string; live?: LiveSession }[];
  intro?: string;
  nowMs?: number;
  /** For a household member (#96): the payer's name, or "" when unknown. */
  householdOf?: string;
  /** Access an owner just gave by hand (lib/access-actions.ts): it opens with the next deploy. */
  opensSoon?: boolean;
};

function envKey(prefix: string, customer: string): string {
  return `${prefix}_${customer.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

export function welcomeSender(customer: string, env: Env = process.env): { from: string; replyTo: string } {
  return {
    from: env[envKey("EMAIL_FROM", customer)]?.trim() || `${PLATFORM_NAME} <hello@${PLATFORM_DOMAIN}>`,
    replyTo: env[envKey("EMAIL_REPLY_TO", customer)]?.trim() || PLATFORM_SUPPORT_EMAIL,
  };
}

/**
 * The owner's welcome.txt for an offering, or undefined. Capped at 4,000 characters. It must be a
 * regular file inside the offering's folder and its source (no symlink out of them): its text is
 * emailed to buyers, so it must never pull in another file.
 */
export function loadWelcomeIntro(offeringSlug: string): string | undefined {
  const dir = offeringDir(offeringSlug);
  if (!dir) return undefined;
  try {
    const real = containedFileRealPath(path.join(dir, "welcome.txt"), dir);
    if (!real) return undefined;
    const text = fs.readFileSync(real, "utf8").trim();
    return text ? text.slice(0, 4000) : undefined;
  } catch {
    return undefined;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function longDate(isoDay: string): string {
  const ms = Date.parse(`${isoDay}T12:00:00Z`);
  return Number.isNaN(ms) ? isoDay : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(ms);
}

/** Subject, plain text and HTML of the email. No Zoom details: emails get forwarded. */
export function composeWelcomeEmail(input: WelcomeInput): { subject: string; text: string; html: string } {
  const course = `${input.siteOrigin}/offerings/${input.record.offering}`;
  const first = input.record.name?.trim().split(/\s+/)[0];
  const next = nextSession(input.modules, input.nowMs ?? Date.now());
  const paragraphs: string[] = [];
  if (input.intro) paragraphs.push(...input.intro.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean));
  if (input.householdOf !== undefined) {
    const who = input.householdOf.trim();
    paragraphs.push(`${who ? `${who} added you` : "You've been added"} to ${input.offeringTitle} as a member of ${who ? "their" : "a"} household.`);
  } else paragraphs.push(`You're enrolled in ${input.offeringTitle}.`);
  paragraphs.push(`Open the course: ${course}\nSign in with this email address (${input.record.email}), or with Google if it's the same address.`);
  if (input.opensSoon) paragraphs.push("Your access opens within about 15 minutes. If the course isn't there yet, try again a little later.");
  if (next) {
    const times = SESSION_ZONES.map((z) => `${sessionTimeRange(next.live, z.timeZone)} ${z.label}`).join(" · ");
    paragraphs.push(`Next live session: ${next.module.title}, ${sessionDate(next.live)}\n${times}\nThe Zoom link and "Add to calendar" are on the course page once you sign in.`);
  }
  if (input.record.until) paragraphs.push(`Your access lasts until ${longDate(input.record.until)}.`);
  paragraphs.push("Questions? Just reply to this email.");

  const greeting = first ? `Hi ${first},` : "Hi,";
  const text = [greeting, ...paragraphs].join("\n\n") + "\n";
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#18181b;max-width:560px">` +
    [greeting, ...paragraphs]
      .map((p) => {
        const safe = escapeHtml(p).replace(/\n/g, "<br>");
        return `<p>${safe.replace(escapeHtml(course), `<a href="${escapeHtml(course)}">${escapeHtml(course)}</a>`)}</p>`;
      })
      .join("") +
    `</div>`;
  return { subject: `You're enrolled: ${input.offeringTitle}`, text, html };
}

/**
 * Sends the welcome email; "disabled" without a Resend key, "skipped-budget" when the day's Resend
 * limit is reached (lib/email-budget.ts; welcome emails are "essential"). Errors are logged without the address.
 */
export async function sendWelcomeEmail(
  customer: string,
  input: WelcomeInput,
  opts: { env?: Env; fetch?: Fetch; store?: BudgetStore | null } = {}
): Promise<"sent" | "disabled" | "failed" | "skipped-budget"> {
  const env = opts.env ?? process.env;
  const key = env.RESEND_API_KEY?.trim();
  if (!key) return "disabled";
  const { from, replyTo } = welcomeSender(customer, env);
  const mail = composeWelcomeEmail(input);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await sendViaResend(
      { from, to: [input.record.email], reply_to: replyTo, subject: mail.subject, text: mail.text, html: mail.html },
      { apiKey: key, priority: "essential", env, fetch: opts.fetch, store: opts.store, signal: ctrl.signal, label: "welcome" }
    );
    if (res === "skipped-budget") return res;
    if (res.ok) return "sent";
    console.error(`[welcome] ${input.record.offering}: Resend answered HTTP ${res.status}`);
    return "failed";
  } catch (e) {
    console.error(`[welcome] ${input.record.offering}: ${e instanceof Error ? e.name : "error"}`);
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}
