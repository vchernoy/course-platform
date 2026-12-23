import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HouseholdSection } from "@/components/course/HouseholdSection";
import { TelegramJoin } from "@/components/course/TelegramJoin";
import { FocusPanel } from "@/components/FocusPanel";
import { isStudentReplyState, QuestionThread } from "@/components/help/QuestionThread";
import { MessengerLink } from "@/components/MessengerLink";
import { PortalBreadcrumbs } from "@/components/portal/PortalBreadcrumbs";
import { getCurrentUserEmail, loadOfferingForViewer, requireOfferingAccess } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { askQuestionAction, type AskState } from "@/lib/help-actions";
import { liveStore } from "@/lib/live-store";
import { getOrderedLessons } from "@/lib/offerings";
import { DAILY_LIMIT, isQuestionId, MAX_MESSAGE, QUESTION_TOPICS, TOPIC_LABEL } from "@/lib/questions";
import { studentReplyAction } from "@/lib/reply-actions";
import { questionRepliesNow, questionsNow } from "@/lib/threads";
import { isSafeSlug } from "@/lib/slug";
import { hasTelegramGroup, payerHousehold } from "@/lib/student-blocks";
import { HONEYPOT_FIELD } from "@/lib/subscribe";
import { normalizeEmail } from "@/lib/students";

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams: Promise<{ asked?: string | string[]; page?: string | string[]; replied?: string | string[]; q?: string | string[]; household?: string | string[] }>;
};

export const metadata: Metadata = { title: "Help", robots: { index: false, follow: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const STATE_TEXT: Record<AskState, { text: string; ok?: boolean }> = {
  ok: { text: "The course team got your question.", ok: true },
  empty: { text: "Please pick a topic and write your question." },
  long: { text: `That's too long: please keep it under ${MAX_MESSAGE.toLocaleString("en-US")} characters.` },
  links: { text: "Please leave links out (they get caught by spam filters). Describe the page instead." },
  limit: { text: `You've sent ${DAILY_LIMIT} questions today. Please try again tomorrow.` },
  unavailable: { text: "Questions can't be sent from this site yet. Please email the course team instead." },
  error: { text: "Something went wrong and your question wasn't sent. Please try again in a minute." },
};

/**
 * Help for a course (#98): ask the team a question, see your earlier questions, join the Telegram
 * group and add a household member (the last two as on the course page, lib/student-blocks.ts).
 */
export default async function OfferingHelpPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  await requireOfferingAccess(offeringSlug);
  let offering;
  try {
    ({ offering } = await loadOfferingForViewer(offeringSlug));
  } catch {
    notFound();
  }
  const sp = await searchParams;
  const asked = one(sp.asked) as AskState;
  const state = STATE_TEXT[asked];
  const lessons = getOrderedLessons(offering);
  const pageParam = one(sp.page);
  const page = lessons.some((l) => l.lessonSlug === pageParam) ? pageParam : "";
  const email = (await getCurrentUserEmail()) ?? "";
  const customer = customerOfOffering(offeringSlug);
  const live = liveStore();
  const me = normalizeEmail(email);
  const mine = customer && email ? (await questionsNow(customer, offeringSlug, live)).filter((q) => normalizeEmail(q.email) === me) : [];
  const replies = customer && mine.length ? await questionRepliesNow(customer, offeringSlug, live) : new Map();
  const replied = one(sp.replied);
  const repliedTo = one(sp.q);
  const replyResult = isStudentReplyState(replied) && isQuestionId(repliedTo) ? { id: repliedTo, state: replied } : undefined;
  const household = await payerHousehold(offeringSlug);
  const telegramGroup = hasTelegramGroup(offeringSlug);
  const titleOf = new Map(lessons.map((l) => [l.lessonSlug, l.title]));
  const field =
    "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30";

  return (
    <main className="mx-auto max-w-3xl px-6 py-8 lg:py-12">
      <PortalBreadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: offering.title, href: `/offerings/${offeringSlug}` }, { label: "Help" }]} />
      <h1 className="mt-4 text-3xl font-bold tracking-tight text-zinc-900">Help</h1>
      <p className="mt-2 text-sm text-zinc-600">
        Ask the course team about the material, signing in, payment or anything else. Their replies show here, under <strong>Your questions</strong>, and you get an email at{" "}
        <span className="font-medium text-zinc-800">{email}</span> when they reply.
      </p>
      {telegramGroup || household ? (
        <ul className="mt-3 flex flex-wrap gap-x-5 text-sm" data-help-more>
          {telegramGroup ? (
            <li>
              <a href="#telegram" className="inline-block py-1.5 font-medium text-zinc-900 underline underline-offset-2">
                Telegram group
              </a>
            </li>
          ) : null}
          {household ? (
            <li>
              <a href="#household" className="inline-block py-1.5 font-medium text-zinc-900 underline underline-offset-2">
                Household members
              </a>
            </li>
          ) : null}
        </ul>
      ) : null}

      <section id="ask" className="mt-8 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-labelledby="ask-title">
        <h2 id="ask-title" className="text-lg font-semibold text-zinc-900">
          Ask a question
        </h2>
        {state?.ok ? (
          <FocusPanel role="status" data-asked={asked} className="mt-4 rounded-xl border-2 border-emerald-300 bg-emerald-50 px-4 py-3 text-emerald-950">
            <p className="text-base font-semibold">
              <span aria-hidden="true">✓ </span>Question sent
            </p>
            <p className="mt-1 text-sm">
              {state.text}{" "}
              {mine.length ? (
                <a href="#mine-title" className="font-medium underline underline-offset-2">
                  It&apos;s below under Your questions
                </a>
              ) : (
                "It will show below under Your questions"
              )}
              {live ? "" : " (within about 15 minutes)"}. You&apos;ll get an email when they reply.
            </p>
          </FocusPanel>
        ) : state ? (
          <FocusPanel role="alert" data-asked={asked} className="mt-4 rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
            {state.text}
          </FocusPanel>
        ) : null}
        <form action={askQuestionAction} className="mt-4 space-y-4" data-help-form>
          <input type="hidden" name="offering" value={offeringSlug} />
          <div aria-hidden className="hidden">
            <label>
              Leave empty <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <label className="block text-sm font-medium text-zinc-800">
            Topic
            <select name="topic" required defaultValue={page ? "material" : ""} className={field}>
              <option value="" disabled>
                Choose…
              </option>
              {QUESTION_TOPICS.map((t) => (
                <option key={t} value={t}>
                  {TOPIC_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium text-zinc-800">
            Lesson <span className="font-normal text-zinc-500">(optional)</span>
            <select name="page" defaultValue={page} className={field}>
              <option value="">Not about a particular lesson</option>
              {lessons.map((l) => (
                <option key={l.lessonSlug} value={l.lessonSlug}>
                  {l.title}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium text-zinc-800">
            Your question
            <textarea name="message" required maxLength={MAX_MESSAGE} rows={6} className={field} />
          </label>
          <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-zinc-900 px-5 text-sm font-medium text-white hover:bg-zinc-800">
            Send
          </button>
        </form>
        <MessengerLink href={offering.messenger} />
      </section>

      {mine.length ? (
        <section className="mt-10" aria-labelledby="mine-title" data-my-questions>
          <h2 id="mine-title" className="text-lg font-semibold text-zinc-900">
            Your questions
          </h2>
          {live ? null : <p className="mt-1 text-xs text-zinc-500">A new question or reply shows here within about 15 minutes.</p>}
          <ul className="mt-4 space-y-4">
            {mine.map((q) => (
              <QuestionThread
                key={q.id}
                question={q}
                replies={replies.get(q.id) ?? []}
                pageTitle={q.page ? titleOf.get(q.page) : undefined}
                action={studentReplyAction}
                result={replyResult?.id === q.id ? replyResult.state : undefined}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {telegramGroup ? (
        <section id="telegram" className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-labelledby="telegram-title">
          <h2 id="telegram-title" className="text-lg font-semibold text-zinc-900">
            Telegram group
          </h2>
          <TelegramJoin offering={offeringSlug} />
        </section>
      ) : null}
      {household ? (
        <div className="mt-10">
          <HouseholdSection offering={offeringSlug} seats={household.seats} household={household.household} result={one(sp.household) || undefined} onHelpPage />
        </div>
      ) : null}
    </main>
  );
}
