/**
 * Sends a Help-page question (#98) to the team through Resend, with the student as reply-to.
 * "disabled" without RESEND_API_KEY (the question is still recorded and shows in the admin inbox).
 * Never throws; errors are logged without addresses.
 */
import { welcomeSender } from "@/lib/welcome-email";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export async function sendQuestionEmail(
  customer: string,
  mail: { to: readonly string[]; replyTo: string; subject: string; text: string; html: string },
  opts: { env?: Env; fetch?: Fetch } = {}
): Promise<"sent" | "disabled" | "failed"> {
  const env = opts.env ?? process.env;
  const key = env.RESEND_API_KEY?.trim();
  if (!key || mail.to.length === 0) return "disabled";
  const { from } = welcomeSender(customer, env);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await (opts.fetch ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      signal: ctrl.signal,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [...mail.to], reply_to: mail.replyTo, subject: mail.subject, text: mail.text, html: mail.html }),
    });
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
