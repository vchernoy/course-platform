import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PrintButton } from "@/components/admin/PrintButton";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { isPersonId, type LogEntry } from "@/lib/course-log";
import { courseTitles, describeEntry, loadCourseRecord, playedText, summarizeLog, utcTime, type CourseRecord, type CourseTitles } from "@/lib/course-record";
import { formatMoney, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { STATUS_LABEL, VIA_LABEL } from "@/lib/roster-filter";
import { isSafeSlug } from "@/lib/slug";

/** Personal data, read anew each time: never cached, never indexed, and no name or email in the title or address. */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Course record · Admin", robots: { index: false, follow: false } };

type Props = { params: Promise<{ offeringSlug: string; person: string }> };

const money = (minor: number | undefined, currency = "usd") => (minor === undefined ? "amount not recorded" : formatMoney(minor / 100, currency));

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="break-after-avoid text-lg font-semibold text-zinc-900">{title}</h2>
      <div className="mt-2 text-sm text-zinc-800">{children}</div>
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-zinc-500">{label}</dt>
          <dd className="text-zinc-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Payments({ record }: { record: CourseRecord }) {
  if (!record.payments.length && !record.credits.length) {
    return <p>No payment through this site.{record.row?.via.length ? ` How they got access: ${record.row.via.map((v) => VIA_LABEL[v]).join(", ")}.` : ""}</p>;
  }
  return (
    <ul className="space-y-3">
      {record.payments.map((p) => (
        <li key={p.stripeSession} className="break-inside-avoid" data-payment>
          <Facts
            rows={[
              ["Paid", `${money(p.amount, p.currency)} on ${utcTime(p.paidAt)}`],
              ...(p.listAmount !== undefined && p.listAmount !== p.amount ? ([["Full price", money(p.listAmount, p.currency)]] as [string, ReactNode][]) : []),
              ...(p.name ? ([["Name given at checkout", p.name]] as [string, ReactNode][]) : []),
              ["Stripe Checkout session", <span key="s" className="break-all font-mono text-xs">{p.stripeSession}</span>],
              ...(p.refund
                ? // A lost dispute counts as a refund, but it was the bank that gave the money back.
                  ([[p.refund.dispute ? "Dispute lost" : "Refunded", `${money(p.refund.amount, p.refund.currency ?? p.currency)} on ${utcTime(p.refund.refundedAt)}`]] as [string, ReactNode][])
                : []),
              ...(p.dispute ? ([["Payment disputed", `${money(p.dispute.amount, p.dispute.currency ?? p.currency)} on ${utcTime(p.dispute.at)}, not decided yet`]] as [string, ReactNode][]) : []),
            ]}
          />
        </li>
      ))}
      {record.credits.map((c) => (
        <li key={c.creditId}>Enrolled with a credit on {utcTime(c.enrolledAt)}</li>
      ))}
    </ul>
  );
}

function Access({ record }: { record: CourseRecord }) {
  const { row } = record;
  return (
    <>
      <Facts
        rows={[
          ["Access now", row ? `${STATUS_LABEL[row.status]}${row.until ? `, last day ${row.until}` : row.status === "active" ? ", no end date" : ""}` : "none"],
          ...(row?.addedAt ? ([["Since", row.addedAt]] as [string, ReactNode][]) : []),
          ...(row?.householdOf ? ([["How", "a place in another student's household"]] as [string, ReactNode][]) : []),
        ]}
      />
      {record.changes.length ? (
        <ul className="mt-2 list-disc pl-5">
          {record.changes.map((c) => (
            <li key={c.id}>
              {utcTime(c.at)}: the course team {c.action === "end" ? "closed access" : `gave access${c.until ? `, last day ${c.until}` : ", no end date"}`}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function clock(day: string, at: number): string {
  const t = utcTime(at);
  return t.startsWith(day) ? t.slice(11) : t;
}

function Timeline({ entries, titles }: { entries: readonly LogEntry[]; titles: CourseTitles }) {
  return (
    <table className="w-full text-left text-sm" data-timeline>
      <thead className="border-b border-zinc-300 text-xs text-zinc-500">
        <tr>
          <th className="py-1 pr-4 font-medium">Day</th>
          <th className="py-1 pr-4 font-medium">Time (UTC)</th>
          <th className="py-1 pr-4 font-medium">What</th>
          <th className="py-1 font-medium">Recorded by</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e, i) => {
          const d = describeEntry(e, titles);
          return (
            <tr key={`${e.day}|${e.kind}|${e.item}`} className="break-inside-avoid border-b border-zinc-100 align-top">
              <td className="whitespace-nowrap py-1 pr-4 text-zinc-900">{entries[i - 1]?.day === e.day ? "" : e.day}</td>
              <td className="whitespace-nowrap py-1 pr-4 text-zinc-600">{e.last - e.first < 60 ? clock(e.day, e.first) : `${clock(e.day, e.first)}–${clock(e.day, e.last)}`}</td>
              <td className="py-1 pr-4 text-zinc-900">
                {d.what}
                {d.detail ? <span className="text-zinc-600">, {d.detail}</span> : null}
              </td>
              <td className="py-1 text-xs text-zinc-500">{d.browser ? "the student's browser" : "the site"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Log({ record, offering, titles }: { record: CourseRecord; offering: OfferingMeta; titles: CourseTitles }) {
  const { log } = record;
  if (log === "off") return <p>No log is kept here: Upstash Redis isn&apos;t set up.</p>;
  if (log === "error") return <p className="text-red-700">The log couldn&apos;t be read just now. Reload the page in a minute before you print it.</p>;
  const summary = log ? summarizeLog(log.entries) : null;
  if (!log || !summary) return <p>Nothing is logged for this person in this course.</p>;
  const total = offering.modules.reduce((n, m) => n + m.lessons.length, 0);
  return (
    <>
      <Facts
        rows={[
          ["First and last use", `${utcTime(summary.firstAt)} and ${utcTime(summary.lastAt)}, on ${summary.days} ${summary.days === 1 ? "day" : "days"}`],
          ["Pages opened", `${summary.pages} (the course has ${total}); marked as done: ${summary.done}`],
          ["Recordings played", summary.played ? `${playedText(summary.played)}, as reported by the student's browser` : "none"],
          ["Self-tests taken", String(summary.tests)],
          ["Zoom link opened", summary.zoom ? `for ${summary.zoom} live ${summary.zoom === 1 ? "session or day" : "sessions or days"}` : "no"],
        ]}
      />
      {log.dropped ? <p className="mt-2 text-zinc-600">The log is at its limit: {log.dropped} of its oldest entries were dropped.</p> : null}
      <div className="mt-4 overflow-x-auto print:overflow-visible">
        <Timeline entries={log.entries} titles={titles} />
      </div>
    </>
  );
}

/**
 * Owners only (the same check as the Enrollments page): one person's record in one course, made to be
 * printed, for example as evidence when a payment is disputed (docs/course-log.md). `person` is a
 * hash of the email, so no address ends up in a URL or a server log.
 */
export default async function CourseRecordPage({ params }: Props) {
  const { offeringSlug, person } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  const viewer = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(viewer, offeringSlug)) forbidden();
  if (!isPersonId(person)) notFound();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();
  const record = await loadCourseRecord(customer, offeringSlug, person, viewer);
  if (!record) notFound();
  const titles = courseTitles(offeringSlug);

  return (
    <main data-course-record>
      <p className="text-sm text-zinc-500 print:hidden">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        /{" "}
        <Link href={`/admin/offerings/${offeringSlug}/students`} className="underline-offset-2 hover:underline">
          Students
        </Link>{" "}
        / Course record
      </p>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Course record</h1>
        <PrintButton />
      </div>
      <div className="mt-3 text-sm">
        <Facts
          rows={[
            ["Student", `${record.name ? `${record.name}, ` : ""}${record.email}`],
            ["Course", offering.title],
            ["Printed from the course site on", `${utcTime(new Date().toISOString())}. All times on this page are UTC.`],
          ]}
        />
      </div>

      <Section title="Payment">
        <Payments record={record} />
      </Section>
      <Section title="Access">
        <Access record={record} />
      </Section>
      <Section title="Use of the course">
        <Log record={record} offering={offering} titles={titles} />
        <p className="mt-3 text-xs text-zinc-500">
          One line per day and item, with the first and the last time. The site records pages and self-tests itself. Minutes of recordings and the Zoom link are
          reported by the student&apos;s browser; minutes are real playing time, and the site doesn&apos;t count more of them than have
          passed (give or take a few). Attendance of a live session is in
          Zoom&apos;s own reports. Use before this log was introduced (end of December 2026) isn&apos;t in it.
        </p>
      </Section>
      <Section title="Self-test scores">
        {record.scores === null ? (
          <p className="text-red-700">The scores couldn&apos;t be read just now.</p>
        ) : record.scores.length ? (
          <ul className="list-disc pl-5">
            {record.scores.map((s, i) => (
              <li key={i}>
                {s.day}: {s.title}
                {s.page ? ` (${s.page})` : ""}, {s.score} of {s.total}
              </li>
            ))}
          </ul>
        ) : (
          <p>None saved.</p>
        )}
      </Section>
      <Section title="Messages to the course team">
        {record.messages === null ? (
          <p className="text-red-700">The messages couldn&apos;t be read just now.</p>
        ) : record.messages.length ? (
          <ol className="space-y-4">
            {record.messages.map((m, i) => (
              <li key={i} className="border-l-2 border-zinc-200 pl-3" data-message={m.kind}>
                <p className="text-xs text-zinc-500">
                  {utcTime(m.at)}, {m.kind === "question" ? `asked on the Help page${m.about ? ` about “${titles.page(m.about)}”` : ""}` : "sent with the contact form"}
                  {m.verified ? "" : " (the email address was typed in, not verified)"}
                </p>
                <p className="whitespace-pre-wrap break-words">{m.message}</p>
                {m.replies.map((r, j) => (
                  <div key={j} className="mt-2 pl-3">
                    <p className="text-xs text-zinc-500">
                      {utcTime(r.at)}, {r.from === "team" ? "reply of the course team" : "the student"}
                    </p>
                    <p className="whitespace-pre-wrap break-words">{r.message}</p>
                  </div>
                ))}
              </li>
            ))}
          </ol>
        ) : (
          <p>None.</p>
        )}
      </Section>
    </main>
  );
}
