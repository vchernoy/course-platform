import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadPersonNames, nameOf } from "@/lib/person-names";
import { MailtoLink } from "@/components/MailtoLink";
import { ContactMessageList } from "@/components/admin/ContactMessageList";
import { isReplyState, ReplyThread } from "@/components/admin/ReplyThread";
import { setQuestionStatusAction } from "@/lib/help-actions";
import { liveStore } from "@/lib/live-store";
import { replyToQuestionAction } from "@/lib/reply-actions";
import { contactMessagesNow, contactRepliesNow, questionRepliesNow, questionsNow } from "@/lib/threads";
import { getOrderedLessons, loadOffering } from "@/lib/offerings";
import { isQuestionId, QUESTION_STATUSES, TOPIC_LABEL, type QuestionStatus } from "@/lib/questions";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams: Promise<{ status?: string; show?: string; reply?: string; to?: string }> };

export const metadata: Metadata = { title: "Questions · Admin", robots: { index: false, follow: false } };

const LABEL: Record<QuestionStatus, string> = { new: "New", answered: "Answered", closed: "Closed" };
const BADGE: Record<QuestionStatus, string> = {
  new: "bg-sky-50 text-sky-900 border-sky-200",
  answered: "bg-emerald-50 text-emerald-900 border-emerald-200",
  closed: "bg-zinc-100 text-zinc-700 border-zinc-200",
};

/** Owners and editors: students' questions from the Help page (#98), newest first. */
export default async function AdminQuestionsPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  if (!canAdminMutateOffering(await getCurrentUserEmail(), offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();
  const sp = await searchParams;
  const live = liveStore();
  const all = await questionsNow(customer, offeringSlug, live);
  const names = loadPersonNames(customer);
  const showAll = sp.show === "all";
  // The message just answered or marked stays in view, even when it's no longer new.
  const to = isQuestionId(sp.to) ? sp.to : undefined;
  const replyState = isReplyState(sp.reply) ? sp.reply : undefined;
  const shown = showAll ? all : all.filter((q) => q.status === "new" || q.id === to);
  const replies = await questionRepliesNow(customer, offeringSlug, live);
  const titleOf = new Map(getOrderedLessons(offering).map((l) => [l.lessonSlug, l.title]));
  // Visitors' messages about this course from site contact forms (`<ContactForm offering=...>`).
  const allContact = await contactMessagesNow(customer, { offering: offeringSlug }, live);
  const shownContact = showAll ? allContact : allContact.filter((m) => m.status === "new" || m.id === to);
  const contactReplies = await contactRepliesNow(customer, shownContact.map((m) => m.site), live);
  const counts = Object.fromEntries(QUESTION_STATUSES.map((s) => [s, all.filter((q) => q.status === s).length])) as Record<QuestionStatus, number>;

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Questions
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Questions</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        From the course&apos;s Help page, and below, from site contact forms about this course. Each one is also emailed to the team. Answer with <strong>Send reply</strong>{" "}
        under a message: a student sees your reply on the course&apos;s Help page and gets a short email with a link; a contact-form visitor gets your reply by email. Stored in the
        private users source (<code>config/questions/</code>, <code>config/question-replies/</code>)
        {live ? "; new messages, replies and status changes show here at once." : "; new messages, replies and status changes appear after the next deploy, about 15 minutes."}
      </p>
      {sp.status === "saved" ? (
        <p role="status" className="mt-3 text-sm text-emerald-800">
          {live ? "Saved." : "Saved. It shows here after the next deploy."}
        </p>
      ) : sp.status === "error" ? (
        <p role="alert" className="mt-3 text-sm text-red-700">
          Couldn&apos;t save that. Please try again.
        </p>
      ) : null}
      <p className="mt-4 text-sm text-zinc-700">
        {counts.new} new · {counts.answered} answered · {counts.closed} closed ·{" "}
        {showAll ? (
          <Link href={`/admin/offerings/${offeringSlug}/questions`} className="underline underline-offset-2">
            Show new only
          </Link>
        ) : (
          <Link href={`/admin/offerings/${offeringSlug}/questions?show=all`} className="underline underline-offset-2">
            Show all
          </Link>
        )}
      </p>

      {shown.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">{showAll ? "No questions yet." : "No new questions."}</p>
      ) : (
        <ul className="mt-6 space-y-4" data-admin-questions>
          {shown.map((q) => (
            <li key={q.id} id={`q-${q.id}`} className="rounded-xl border border-zinc-200 bg-white p-4 text-sm shadow-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span className={`inline-flex rounded-full border px-2 py-0.5 font-medium ${BADGE[q.status]}`}>{LABEL[q.status]}</span>
                <span>{new Date(q.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })} PT</span>
                <span>· {TOPIC_LABEL[q.topic]}</span>
                {q.page ? (
                  <span>
                    ·{" "}
                    <Link href={`/offerings/${offeringSlug}/${q.page}`} className="underline underline-offset-2">
                      {titleOf.get(q.page) ?? q.page}
                    </Link>
                  </span>
                ) : null}
              </div>
              <p className="mt-2 font-medium text-zinc-900">
                {nameOf(names, q.email) ? `${nameOf(names, q.email)} · ` : ""}
                <MailtoLink email={q.email} className="underline-offset-2 hover:underline" />
              </p>
              <p className="mt-2 whitespace-pre-wrap text-zinc-800">{q.message}</p>
              {q.statusBy ? <p className="mt-2 text-xs text-zinc-500">Marked {LABEL[q.status].toLowerCase()} by {q.statusBy}</p> : null}
              <ReplyThread
                kind="question"
                replies={replies.get(q.id) ?? []}
                action={replyToQuestionAction}
                hidden={{ offering: offeringSlug, id: q.id }}
                note="The student sees it on the Help page and gets a short email with a link (not the reply itself). Links are fine."
                result={to === q.id ? replyState : undefined}
              />
              <form action={setQuestionStatusAction} className="mt-3 flex flex-wrap gap-2">
                <input type="hidden" name="offering" value={offeringSlug} />
                <input type="hidden" name="id" value={q.id} />
                {QUESTION_STATUSES.filter((s) => s !== q.status).map((s) => (
                  <button key={s} type="submit" name="status" value={s} className="rounded-lg border border-zinc-300 bg-white px-3 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50">
                    {s === "new" ? "Reopen" : `Mark ${LABEL[s].toLowerCase()}`}
                  </button>
                ))}
              </form>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mt-10 text-lg font-semibold text-zinc-900">From site contact forms</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        Visitors (usually not enrolled) who wrote through a site page&apos;s &quot;Write to us&quot; form about this course (<code>config/contact/</code>).
      </p>
      {shownContact.length === 0 ? (
        <p className="mt-4 text-sm text-zinc-600">{showAll ? "No messages yet." : "No new messages."}</p>
      ) : (
        <ContactMessageList messages={shownContact} offering={offeringSlug} replies={contactReplies} result={to && replyState ? { to, state: replyState } : undefined} />
      )}
    </main>
  );
}
