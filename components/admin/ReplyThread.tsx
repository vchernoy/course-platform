import { FocusPanel } from "@/components/FocusPanel";
import { Linkified } from "@/components/Linkified";
import { MAX_MESSAGE } from "@/lib/questions";
import type { Reply } from "@/lib/replies";
import type { ReplyState } from "@/lib/reply-actions";

/** What the admin sees after "Send reply". `to`: where the reply went (a contact message's address). */
export function replyStateText(state: ReplyState, kind: "question" | "contact", to?: string): string {
  switch (state) {
    case "sent":
      return kind === "question" ? "Reply sent. The student got a short email with a link to it." : `Reply sent by email to ${to ?? "the visitor"}.`;
    case "nomail":
      return "Reply saved, but no email went out: email isn't set up (RESEND_API_KEY).";
    case "unsent":
      return kind === "question"
        ? "Reply saved and shown to the student, but the notification email couldn't be sent."
        : `Reply saved, but the email to ${to ?? "the visitor"} couldn't be sent. Use "Email it again" under the reply, or write to them directly.`;
    case "empty":
      return "Please write a reply.";
    case "long":
      return `That's too long: up to ${MAX_MESSAGE.toLocaleString("en-US")} characters.`;
    case "missing":
      return "That message wasn't found.";
    case "unavailable":
      return "Replies can't be recorded here: the users source isn't writable.";
    case "error":
      return "Couldn't send the reply (it wasn't saved). Please try again.";
  }
}

export const REPLY_STATES: readonly ReplyState[] = ["sent", "nomail", "unsent", "empty", "long", "missing", "unavailable", "error"];
export function isReplyState(v: unknown): v is ReplyState {
  return typeof v === "string" && (REPLY_STATES as readonly string[]).includes(v);
}

/** After "Student" or "Visitor": the name with the reply; one from an email is only what their mail program says. */
const replyName = (r: Reply) => (r.name ? (r.via === "email" ? ` (“${r.name}” in the email)` : ` (${r.name})`) : "");

const when = (iso: string) => `${new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })} PT`;

/**
 * The conversation under a question or contact message in the admin (the first message is shown
 * above it by the caller), and the reply box. Team replies on the right.
 */
export function ReplyThread({
  kind,
  replies,
  action,
  hidden,
  note,
  result,
  to,
  resend,
}: {
  kind: "question" | "contact";
  /** Contact messages: an "Email it again" button under each team reply (lib/reply-actions.ts resendContactReplyAction). */
  resend?: (formData: FormData) => Promise<void>;
  replies: readonly Reply[];
  action: (formData: FormData) => Promise<void>;
  /** Hidden form fields naming the message (offering/site, id). */
  hidden: Record<string, string>;
  /** Where the reply goes, under the box. */
  note: string;
  result?: ReplyState;
  to?: string;
}) {
  return (
    <div className="mt-3" data-reply-thread={kind}>
      {replies.length ? (
        <ol className="space-y-2 border-l-2 border-zinc-100 pl-3" aria-label="Replies">
          {replies.map((r) => (
            <li key={r.id} className={`flex ${r.from === "team" ? "justify-end" : "justify-start"}`} data-from={r.from}>
              <div className={`max-w-[85%] rounded-2xl px-3 py-2 ${r.from === "team" ? "rounded-br-sm bg-emerald-50 text-zinc-900" : "rounded-bl-sm border border-zinc-200 bg-white text-zinc-900"}`}>
                <p className="text-xs text-zinc-500">
                  <span className="font-medium text-zinc-700">{r.from === "team" ? `Team (${r.by})` : `${kind === "question" ? "Student" : "Visitor"}${replyName(r)}`}</span> ·{" "}
                  <time dateTime={r.at}>{when(r.at)}</time>
                  {r.via === "email" ? (
                    <span className="ml-1 rounded bg-zinc-100 px-1 text-[10px] uppercase tracking-wide text-zinc-500" data-via="email">
                      by email
                    </span>
                  ) : null}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words">{r.from === "team" ? <Linkified text={r.message} /> : r.message}</p>
                {resend && kind === "contact" && r.from === "team" ? (
                  <form action={resend} className="mt-1 text-right" data-resend-reply={r.id}>
                    {Object.entries(hidden).map(([name, value]) => (
                      <input key={name} type="hidden" name={name} value={value} />
                    ))}
                    <input type="hidden" name="reply" value={r.id} />
                    <button type="submit" className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-800">
                      Email it again
                    </button>
                  </form>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {result ? (
        <FocusPanel
          role={result === "sent" ? "status" : "alert"}
          data-reply-result={result}
          className={`mt-3 rounded-lg border px-3 py-2 text-sm font-medium ${
            result === "sent" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : result === "nomail" || result === "unsent" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          {result === "sent" ? "✓ " : ""}
          {replyStateText(result, kind, to)}
        </FocusPanel>
      ) : null}
      <form action={action} className="mt-3" data-reply-form>
        {Object.entries(hidden).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <label className="block text-xs font-medium text-zinc-700">
          Reply
          <textarea
            name="message"
            required
            maxLength={MAX_MESSAGE}
            rows={3}
            className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30"
          />
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="submit" className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800">
            Send reply
          </button>
          <span className="text-xs text-zinc-500">{note}</span>
        </div>
      </form>
    </div>
  );
}
