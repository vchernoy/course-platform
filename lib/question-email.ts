/**
 * Sends a Help-page question (#98) to the team through Resend, with the student as reply-to.
 * "disabled" without RESEND_API_KEY (the question is still recorded and shows in the admin inbox).
 * Never throws; errors are logged without addresses.
 */
import { sendViaResend, type BudgetStore, type EmailPriority } from "@/lib/email-budget";
import { welcomeSender } from "@/lib/welcome-email";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export async function sendQuestionEmail(
  customer: string,
  mail: { to: readonly string[]; replyTo: string; subject: string; text: string; html: string },
  /** priority (lib/email-budget.ts): "low" for team notifications (default), "essential" for emails to students/visitors. */
  opts: {
    env?: Env;
    fetch?: Fetch;
    priority?: EmailPriority;
    store?: BudgetStore | null;
    /** Resend's Idempotency-Key: a repeat within 24 hours sends nothing new (and isn't counted again). */
    idempotencyKey?: string;
  } = {}
): Promise<"sent" | "disabled" | "failed" | "skipped-budget"> {
  const env = opts.env ?? process.env;
  const key = env.RESEND_API_KEY?.trim();
  if (!key || mail.to.length === 0) return "disabled";
  const { from } = welcomeSender(customer, env);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await sendViaResend(
      { from, to: [...mail.to], reply_to: mail.replyTo, subject: mail.subject, text: mail.text, html: mail.html },
      {
        apiKey: key,
        priority: opts.priority ?? "low",
        env,
        fetch: opts.fetch,
        store: opts.store,
        signal: ctrl.signal,
        label: "help",
        ...(opts.idempotencyKey ? { headers: { "Idempotency-Key": opts.idempotencyKey } } : {}),
      }
    );
    if (res === "skipped-budget") return res;
    if (res.ok) return "sent";
    console.error(`[help] Resend answered HTTP ${res.status}`);
    return "failed";
  } catch (e) {
    console.error(`[help] ${e instanceof Error ? e.name : "error"}`);
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}

/** Where questions go when the routing finds nobody: the customer's reply-to (support) address. */
export function fallbackRecipient(customer: string, env: Env = process.env): string {
  const m = /<([^>]+)>/.exec(welcomeSender(customer, env).replyTo);
  return (m ? m[1]! : welcomeSender(customer, env).replyTo).trim();
}
