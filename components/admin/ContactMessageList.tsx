import Link from "next/link";
import { MailtoLink } from "@/components/MailtoLink";
import { ReplyThread } from "@/components/admin/ReplyThread";
import type { ContactWithStatus } from "@/lib/contact";
import { setContactStatusAction } from "@/lib/contact-actions";
import { QUESTION_STATUSES, type QuestionStatus } from "@/lib/questions";
import { inboundConfig } from "@/lib/inbound-email";
import { nameOf, type PersonNames } from "@/lib/person-names";
import type { Reply } from "@/lib/replies";
import { replyToContactAction, resendContactReplyAction, type ReplyState } from "@/lib/reply-actions";

const LABEL: Record<QuestionStatus, string> = { new: "New", answered: "Answered", closed: "Closed" };
const BADGE: Record<QuestionStatus, string> = {
  new: "bg-sky-50 text-sky-900 border-sky-200",
  answered: "bg-emerald-50 text-emerald-900 border-emerald-200",
  closed: "bg-zinc-100 text-zinc-700 border-zinc-200",
};

/**
 * Visitors' messages from site contact forms (lib/contact.ts), for the site's Messages page and a
 * course's Questions page (`offering`: the status buttons and replies come back there). Under each
 * message: its conversation (`replies`, keyed `<site>/<id>`) and a reply box; the reply is emailed to
 * the visitor's address. `names`: known names, used only for a signed-in sender's message; someone
 * signed out shows by the name they typed, marked so. `result`: the outcome of the last reply, shown at message `to`.
 */
export function ContactMessageList({
  messages,
  offering,
  replies,
  names = new Map(),
  result,
}: {
  messages: readonly ContactWithStatus[];
  offering?: string;
  replies?: ReadonlyMap<string, readonly Reply[]>;
  names?: PersonNames;
  result?: { to: string; state: ReplyState };
}) {
  // With replies by email set up (lib/inbound-email.ts), the visitor's answer comes back here.
  const repliesLand = inboundConfig() ? "if they answer it, their reply shows up here." : "replies to it come to your support address.";
  const nameFor = (m: ContactWithStatus) => (m.verified ? nameOf(names, m.email) : undefined) ?? m.name;
  return (
    <ul className="mt-6 space-y-4" data-admin-contact-messages>
      {messages.map((m) => (
        <li key={`${m.site}/${m.id}`} id={`c-${m.id}`} className="rounded-xl border border-zinc-200 bg-white p-4 text-sm shadow-sm">
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span className={`inline-flex rounded-full border px-2 py-0.5 font-medium ${BADGE[m.status]}`}>{LABEL[m.status]}</span>
            <span className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 font-medium text-violet-900">Contact form</span>
            <span>{new Date(m.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })} PT</span>
            <span>
              ·{" "}
              <Link href={`/s/${m.site}${m.page === "index" ? "" : `/${m.page}`}`} className="underline underline-offset-2">
                {m.site}
                {m.page === "index" ? "" : `/${m.page}`}
              </Link>
            </span>
            {m.offering ? <span>· {m.offering}</span> : null}
          </div>
          <p className="mt-2 font-medium text-zinc-900">
            {nameFor(m) ? `${nameFor(m)} · ` : ""}
            <MailtoLink email={m.email} className="underline-offset-2 hover:underline" />{" "}
            <span className="text-xs font-normal text-zinc-500">{m.verified ? "(signed in)" : m.name ? "(name and email typed by the visitor, not verified)" : "(not verified)"}</span>
          </p>
          <p className="mt-2 whitespace-pre-wrap text-zinc-800">{m.message}</p>
          {m.statusBy ? <p className="mt-2 text-xs text-zinc-500">Marked {LABEL[m.status].toLowerCase()} by {m.statusBy}</p> : null}
          <ReplyThread
            kind="contact"
            replies={replies?.get(`${m.site}/${m.id}`) ?? []}
            action={replyToContactAction}
            resend={resendContactReplyAction}
            hidden={{ site: m.site, ...(offering ? { offering } : {}), id: m.id }}
            note={`Sent by email to ${m.email}${m.verified ? "" : " (typed by the visitor, not verified)"}; ${repliesLand}`}
            result={result?.to === m.id ? result.state : undefined}
            to={m.email}
          />
          <form action={setContactStatusAction} className="mt-3 flex flex-wrap gap-2">
            <input type="hidden" name="site" value={m.site} />
            {offering ? <input type="hidden" name="offering" value={offering} /> : null}
            <input type="hidden" name="id" value={m.id} />
            {QUESTION_STATUSES.filter((s) => s !== m.status).map((s) => (
              <button key={s} type="submit" name="status" value={s} className="rounded-lg border border-zinc-300 bg-white px-3 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50">
                {s === "new" ? "Reopen" : `Mark ${LABEL[s].toLowerCase()}`}
              </button>
            ))}
          </form>
        </li>
      ))}
    </ul>
  );
}
