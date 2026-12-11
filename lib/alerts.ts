/**
 * Alerts for the platform's owner when something needs a human (#61), e.g. a paid checkout that could
 * not be recorded. Sent to Slack and/or email, whichever is configured; with neither it only logs.
 * Server-only. Never throws, and gives up after a few seconds, so an alert can't break the request
 * that raised it.
 *
 *   ALERTS_SLACK_WEBHOOK_URL  a Slack Incoming Webhook (https://hooks.slack.com/services/…)
 *   RESEND_API_KEY            Resend (resend.com) API key, for email
 *   ALERTS_EMAIL_TO           where alert emails go (comma-separated)
 *   ALERTS_EMAIL_FROM         sender on a domain verified in Resend (default alerts@activepress.app)
 *
 * Alerts carry ids (event, checkout, offering), never a student's email: anything that looks like an
 * email address is masked before sending.
 */
import { PLATFORM_DOMAIN, PLATFORM_NAME } from "@/lib/brand";
import { sendViaResend, type BudgetStore, type EmailPriority } from "@/lib/email-budget";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export type Alert = {
  /** One line, e.g. "Payment not recorded". */
  title: string;
  /** Key facts as label → value (ids, the error message). */
  details?: Record<string, string | undefined>;
};

export type AlertChannel = "slack" | "email";

const TIMEOUT_MS = 4000;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function maskEmails(s: string): string {
  return s.replace(EMAIL, "[email]");
}

function slackUrl(env: Env): string | null {
  const raw = env.ALERTS_SLACK_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname === "hooks.slack.com" ? u.toString() : null;
  } catch {
    return null;
  }
}

function emailConfig(env: Env): { key: string; to: string[]; from: string } | null {
  const key = env.RESEND_API_KEY?.trim();
  const to = (env.ALERTS_EMAIL_TO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
  if (!key || !to.length) return null;
  return { key, to, from: env.ALERTS_EMAIL_FROM?.trim() || `${PLATFORM_NAME} alerts <alerts@${PLATFORM_DOMAIN}>` };
}

/** Which channels are configured (for docs and the admin page). */
export function alertChannels(env: Env = process.env): AlertChannel[] {
  return [...(slackUrl(env) ? (["slack"] as const) : []), ...(emailConfig(env) ? (["email"] as const) : [])];
}

/** The alert as plain lines, emails masked. */
export function alertLines(alert: Alert, env: Env = process.env): string[] {
  const where = env.VERCEL_ENV && env.VERCEL_ENV !== "production" ? ` (${env.VERCEL_ENV})` : "";
  const lines = [`${PLATFORM_NAME}${where}: ${alert.title}`];
  for (const [k, v] of Object.entries(alert.details ?? {})) if (v) lines.push(`${k}: ${v}`);
  return lines.map((l) => maskEmails(l).slice(0, 500));
}

async function post(fetchImpl: Fetch, url: string, init: RequestInit): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { ...init, method: "POST", signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function emailAlert(
  email: { key: string },
  payload: { from: string; to: string[]; subject: string | undefined; text: string },
  opts: { env: Env; fetch: Fetch; priority: EmailPriority; budgetAlerts?: boolean; store?: BudgetStore | null; now?: () => number }
): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await sendViaResend(payload, { apiKey: email.key, signal: ctrl.signal, label: "alert", ...opts });
    return res !== "skipped-budget" && res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Sends the alert to every configured channel; returns the channels that accepted it. */
/**
 * Alert emails go through the daily email budget (lib/email-budget.ts) as "low" priority unless
 * told otherwise; `budgetAlerts: false` is for the budget alert itself (no recursion).
 */
export async function sendAlert(
  alert: Alert,
  opts: { env?: Env; fetch?: Fetch; priority?: EmailPriority; budgetAlerts?: boolean; store?: BudgetStore | null; now?: () => number } = {}
): Promise<AlertChannel[]> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetch ?? fetch;
  const lines = alertLines(alert, env);
  console.error(`[alert] ${lines.join(" | ")}`);
  const jobs: Promise<AlertChannel | null>[] = [];

  const slack = slackUrl(env);
  if (slack) {
    jobs.push(
      post(fetchImpl, slack, { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `:rotating_light: *${lines[0]}*\n${lines.slice(1).join("\n")}` }) }).then((ok) =>
        ok ? "slack" : null
      )
    );
  }
  const email = emailConfig(env);
  if (email) {
    jobs.push(
      emailAlert(email, { from: email.from, to: email.to, subject: lines[0], text: lines.join("\n") }, { env, fetch: fetchImpl, priority: opts.priority ?? "low", budgetAlerts: opts.budgetAlerts, store: opts.store, now: opts.now }).then((ok) =>
        ok ? "email" : null
      )
    );
  }
  const sent = (await Promise.all(jobs)).filter((c): c is AlertChannel => c !== null);
  if (jobs.length && sent.length < jobs.length) console.error(`[alert] delivery failed on ${jobs.length - sent.length} channel(s)`);
  return sent;
}
