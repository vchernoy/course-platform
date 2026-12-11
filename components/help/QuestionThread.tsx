import { FocusPanel } from "@/components/FocusPanel";
import { Linkified } from "@/components/Linkified";
import { DAILY_LIMIT, MAX_MESSAGE, TOPIC_LABEL, type QuestionStatus, type QuestionWithStatus } from "@/lib/questions";
import type { Reply } from "@/lib/replies";
import type { StudentReplyState } from "@/lib/reply-actions";

const STATUS_LABEL: Record<QuestionStatus, string> = { new: "Waiting for a reply", answered: "Answered", closed: "Closed" };

export const STUDENT_REPLY_TEXT: Record<StudentReplyState, string> = {
  ok: "Reply sent. The course team got it by email.",
  empty: "Please write your reply.",
  long: `That's too long: please keep it under ${MAX_MESSAGE.toLocaleString("en-US")} characters.`,
  links: "Please leave links out (they get caught by spam filters). Describe the page instead.",
  limit: `You've sent ${DAILY_LIMIT} questions and replies today. Please try again tomorrow.`,
  closed: "This question is closed. Please ask a new question above.",
  missing: "We couldn't find that question.",
  unavailable: "Replies can't be sent from this site yet. Please email the course team instead.",
  error: "Something went wrong and your reply wasn't sent. Please try again in a minute.",
};

export function isStudentReplyState(v: unknown): v is StudentReplyState {
  return typeof v === "string" && Object.hasOwn(STUDENT_REPLY_TEXT, v);
}

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) + " UTC";

/**
 * One of the student's questions on the Help page as a conversation: their messages on the right,
 * the course team's on the left, and a reply box while it isn't closed. Anchor id="q-<id>" (the
 * notification email links here).
 */
export function QuestionThread({
  question: q,
  replies,
  pageTitle,
  action,
  result,
}: {
  question: QuestionWithStatus;
  replies: readonly Reply[];
  pageTitle?: string;
  action: (formData: FormData) => Promise<void>;
  /** The outcome of this student's last reply here (?replied=…&q=<id>). */
  result?: StudentReplyState;
}) {
  const field = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30";
  return (
    <li id={`q-${q.id}`} className="scroll-mt-20 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm" data-question-thread={q.status}>
      <p className="text-xs text-zinc-500">
        {TOPIC_LABEL[q.topic]}
        {q.page ? ` · ${pageTitle ?? q.page}` : ""} · <span className="font-medium text-zinc-700">{STATUS_LABEL[q.status]}</span>
      </p>
      <ol className="mt-3 space-y-3" aria-label="Conversation">
        <Bubble mine who="You" at={q.at} text={q.message} />
        {replies.map((r) => (
          <Bubble key={r.id} mine={r.from === "student"} who={r.from === "student" ? "You" : "Course team"} at={r.at} text={r.message} links={r.from === "team"} byEmail={r.via === "email"} />
        ))}
      </ol>
      {result ? (
        <FocusPanel
          role={result === "ok" ? "status" : "alert"}
          data-replied={result}
          className={`mt-3 rounded-lg border px-3 py-2 text-sm font-medium ${result === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-800"}`}
        >
          {result === "ok" ? "✓ " : ""}
          {STUDENT_REPLY_TEXT[result]}
        </FocusPanel>
      ) : null}
      {q.status === "closed" ? (
        <p className="mt-3 text-xs text-zinc-500">This question is closed. To follow up, ask a new question above.</p>
      ) : (
        <form action={action} className="mt-3" data-student-reply>
          <input type="hidden" name="offering" value={q.offering} />
          <input type="hidden" name="id" value={q.id} />
          <label className="block text-xs font-medium text-zinc-700">
            Reply
            <textarea name="message" required maxLength={MAX_MESSAGE} rows={3} className={field} />
          </label>
          <button type="submit" className="mt-2 inline-flex min-h-10 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800">
            Send reply
          </button>
        </form>
      )}
    </li>
  );
}

function Bubble({ mine, who, at, text, links, byEmail }: { mine: boolean; who: string; at: string; text: string; links?: boolean; byEmail?: boolean }) {
  return (
    <li className={`flex ${mine ? "justify-end" : "justify-start"}`} data-from={mine ? "student" : "team"}>
      <div className={`max-w-[85%] rounded-2xl px-4 py-2 shadow-sm ${mine ? "rounded-br-sm bg-sky-100 text-zinc-900" : "rounded-bl-sm border border-zinc-200 bg-white text-zinc-900"}`}>
        <p className="text-xs text-zinc-500">
          <span className="font-medium text-zinc-700">{who}</span> · <time dateTime={at}>{when(at)}</time>
          {byEmail ? (
            <span className="ml-1 rounded bg-zinc-100 px-1 text-[10px] uppercase tracking-wide text-zinc-500" data-via="email">
              by email
            </span>
          ) : null}
        </p>
        <p className="mt-1 whitespace-pre-wrap break-words">{links ? <Linkified text={text} /> : text}</p>
      </div>
    </li>
  );
}
