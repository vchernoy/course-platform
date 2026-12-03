import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PortalBreadcrumbs } from "@/components/portal/PortalBreadcrumbs";
import { getCurrentUserEmail, loadOfferingForViewer, requireOfferingAccess } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadQuestions } from "@/lib/enrollment-records";
import { askQuestionAction, type AskState } from "@/lib/help-actions";
import { getOrderedLessons } from "@/lib/offerings";
import { DAILY_LIMIT, MAX_MESSAGE, QUESTION_TOPICS, TOPIC_LABEL, type QuestionStatus } from "@/lib/questions";
import { isSafeSlug } from "@/lib/slug";
import { HONEYPOT_FIELD } from "@/lib/subscribe";
import { normalizeEmail } from "@/lib/students";

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams: Promise<{ asked?: string | string[]; page?: string | string[] }>;
};

export const metadata: Metadata = { title: "Help", robots: { index: false, follow: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const STATE_TEXT: Record<AskState, { text: string; ok?: boolean }> = {
  ok: { text: "Thanks! Your question went to the course team. They'll reply to your email.", ok: true },
  empty: { text: "Please pick a topic and write your question." },
  long: { text: `That's too long: please keep it under ${MAX_MESSAGE.toLocaleString("en-US")} characters.` },
  links: { text: "Please leave links out (they get caught by spam filters). Describe the page instead." },
  limit: { text: `You've sent ${DAILY_LIMIT} questions today. Please try again tomorrow.` },
  unavailable: { text: "Questions can't be sent from this site yet. Please email the course team instead." },
  error: { text: "Something went wrong and your question wasn't sent. Please try again in a minute." },
};

const STATUS_LABEL: Record<QuestionStatus, string> = { new: "Waiting for a reply", answered: "Answered", closed: "Closed" };

/** Help for a course (#98): ask the team a question; see your earlier questions. */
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
  const mine = customer && email ? loadQuestions(customer, offeringSlug).filter((q) => normalizeEmail(q.email) === email) : [];
  const titleOf = new Map(lessons.map((l) => [l.lessonSlug, l.title]));
  const field =
    "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30";

  return (
    <main className="mx-auto max-w-3xl px-6 py-8 lg:py-12">
      <PortalBreadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: offering.title, href: `/offerings/${offeringSlug}` }, { label: "Help" }]} />
      <h1 className="mt-4 text-3xl font-bold tracking-tight text-zinc-900">Help</h1>
      <p className="mt-2 text-sm text-zinc-600">
        Ask the course team about the material, signing in, payment or anything else. They&apos;ll reply to{" "}
        <span className="font-medium text-zinc-800">{email}</span>.
      </p>

      <section id="ask" className="mt-8 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-labelledby="ask-title">
        <h2 id="ask-title" className="text-lg font-semibold text-zinc-900">
          Ask a question
        </h2>
        {state ? (
          <p role="status" data-asked={asked} className={`mt-3 rounded-lg px-3 py-2 text-sm ${state.ok ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
            {state.text}
          </p>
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
      </section>

      {mine.length ? (
        <section className="mt-10" aria-labelledby="mine-title" data-my-questions>
          <h2 id="mine-title" className="text-lg font-semibold text-zinc-900">
            Your questions
          </h2>
          <p className="mt-1 text-xs text-zinc-500">A new question shows here within about 15 minutes.</p>
          <ul className="mt-4 space-y-3">
            {mine.map((q) => (
              <li key={q.id} className="rounded-lg border border-zinc-200 bg-white p-4 text-sm">
                <p className="text-xs text-zinc-500">
                  {new Date(q.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · {TOPIC_LABEL[q.topic]}
                  {q.page ? ` · ${titleOf.get(q.page) ?? q.page}` : ""} · <span className="font-medium text-zinc-700">{STATUS_LABEL[q.status]}</span>
                </p>
                <p className="mt-2 whitespace-pre-wrap text-zinc-800">{q.message}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
