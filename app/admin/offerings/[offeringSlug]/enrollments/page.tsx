import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAccessChanges, loadAllEnrollmentRecords, loadCredits, loadHouseholds, usedCreditIds } from "@/lib/enrollment-records";
import { accessChangeFor, latestAccessChanges, type AccessChange } from "@/lib/access-changes";
import { changeAccessAction } from "@/lib/access-actions";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { giveCreditAction } from "@/lib/credit-actions";
import { enrollmentReport, type EnrollmentStatus } from "@/lib/enrollments-report";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { AdminHousehold } from "@/components/admin/AdminHousehold";
import { householdSeats, RELATION_LABEL, RELATIONS } from "@/lib/household";
import { isSafeSlug } from "@/lib/slug";
import { codeLinkRows, readCodeStats, type CodeLinkRow } from "@/lib/code-link-stats";
import { statsStore, topSources } from "@/lib/referral-stats";
import { loadManualStudentsForCustomer, loadStudentsForCustomer, studentAccessUntil, studentAllowsOffering, todayUtc } from "@/lib/students";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams?: Promise<{ household?: string | string[]; credit?: string; access?: string }> };

export const metadata: Metadata = { title: "Enrollments · Admin", robots: { index: false, follow: false } };

const STATUS: Record<EnrollmentStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-50 text-emerald-900 border-emerald-200" },
  expired: { label: "Expired", className: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  refunded: { label: "Refunded", className: "bg-amber-50 text-amber-900 border-amber-200" },
};

function Badge({ status }: { status: EnrollmentStatus }) {
  const s = STATUS[status];
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${s.className}`}>{s.label}</span>;
}

/** Owners only: who bought this offering, for how much, with which discounts; refunds; manual students. */
const CREDIT_MESSAGES: Record<string, string> = {
  given: "Credit given. It shows here, and comes off the student's price, after the next deploy (about 15 minutes).",
  email: "That isn't an email address.",
  amount: "Enter an amount, e.g. 400 or 199.99.",
  until: "The last day must be a date like 2027-12-31.",
  courses: "List course slugs of this site, or choose any course.",
  scope: "You can give credits only for courses you own.",
  "scope-all": "Only owners of every course can give a credit for any course; list the courses instead.",
  unavailable: "Credits can't be recorded right now (no writable enrollments source).",
  error: "Something went wrong; nothing was recorded.",
};

const ACCESS_MESSAGES: Record<string, string> = {
  "done-grant": "Access given. It takes effect with the next deploy (about 15 minutes).",
  "done-end": "Access closed. It takes effect with the next deploy (about 15 minutes). Refund the payment in Stripe separately if needed.",
  "done-move": "Access moved to the new email. It takes effect with the next deploy (about 15 minutes); they sign in with the new email.",
  email: "That isn't an email address.",
  to: "The new email isn't an email address.",
  same: "The new email is the same as the old one.",
  until: "The last day must be a date like 2027-12-31.",
  "no-access": "This email has no access to this course (yet), so there is nothing to close or move. Changes from the last 15 minutes may not show yet.",
  unavailable: "Access changes can't be recorded right now (no writable enrollments source).",
  error: "Something went wrong; nothing was recorded.",
};

const REASON: Record<NonNullable<AccessChange["reason"]>, string> = {
  added: "added",
  extended: "access set",
  closed: "closed",
  "moved-from": "moved to another email",
  "moved-to": "moved here from another email",
};

export default async function AdminEnrollmentsPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const query = (await searchParams) ?? {};
  const householdResult = query.household;
  const creditState = query.credit;
  const accessState = query.access;
  if (!isSafeSlug(offeringSlug)) notFound();
  if (!canAdminSeeEnrollments(await getCurrentUserEmail(), offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();

  const allRecords = loadAllEnrollmentRecords(customer);
  const report = enrollmentReport(offeringSlug, allRecords, loadManualStudentsForCustomer(customer), todayUtc(), loadHouseholds(customer));
  // Discount-code links (lib/code-link-stats.ts): opens need Redis; paid uses come from the records.
  const store = statsStore();
  let codeRows: CodeLinkRow[] = [];
  try {
    codeRows = codeLinkRows(store ? await readCodeStats(store, offeringSlug) : [], allRecords, offeringSlug);
  } catch (e) {
    console.error(`[code-links] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
    codeRows = codeLinkRows([], allRecords, offeringSlug);
  }
  const money = (minor: number | undefined, currency = "usd") => (minor === undefined ? "—" : formatMoney(minor / 100, currency));
  const used = usedCreditIds(customer);
  const credits = loadCredits(customer)
    .filter((c) => c.fromOffering === offeringSlug)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const writable = enrollmentsWritable(customer);
  // Owners' access changes for this course, newest first, with each person's access now.
  const allChanges = loadAccessChanges(customer);
  const latestChanges = latestAccessChanges(allChanges);
  const effective = loadStudentsForCustomer(customer);
  const today = todayUtc();
  const changes = allChanges.filter((c) => c.offering === offeringSlug).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const accessNow = (email: string) =>
    studentAllowsOffering(effective, email, offeringSlug, today) ? `has access${studentAccessUntil(effective, email, offeringSlug) ? ` until ${studentAccessUntil(effective, email, offeringSlug)}` : ""}` : "no access";
  const revenue = Object.entries(report.revenue).map(([c, m]) => money(m, c)).join(" + ") || "—";
  const sum = (by: Record<string, number>) => Object.entries(by).map(([c, m]) => money(m, c)).join(" + ") || "—";
  const seats = householdSeats(offering);
  const result = typeof householdResult === "string" ? householdResult : undefined;
  const resultText =
    result === "approve" ? "Approved. They get access with the next deploy (about 15 minutes) and a welcome email."
    : result === "decline" ? "Declined."
    : result === "remove" ? "Removed. Their access ends with the next deploy."
    : result?.startsWith("problem:") ? result.slice(8).slice(0, 200)
    : result ? "Something went wrong; nothing was changed." : null;

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Enrollments
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Enrollments</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Paid checkouts recorded by the Stripe webhook (<code>config/enrollments/</code>), refunds (
        <code>config/refunds/</code>) and students added by hand (<code>students.yaml</code>). New payments appear after the next
        deploy, about 15 minutes. Only owners can see this page.
      </p>

      <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-5">
        {[
          ["Paid, active", report.counts.active],
          ["Paid, expired", report.counts.expired],
          ["Refunded", report.counts.refunded],
          ["Added by hand", report.counts.manualActive],
          ["Household members", report.counts.householdMembers],
          ["Participants (paid + household)", report.counts.participants],
          ["Received (all payments)", sum(report.gross)],
          ["Refunded", sum(report.refunds)],
          ["Revenue (net of refunds)", revenue],
          ["Average payment", sum(report.average)],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl border border-zinc-200 bg-white p-4">
            <dt className="text-xs font-medium text-zinc-500">{label}</dt>
            <dd className="mt-1 text-lg font-semibold text-zinc-900">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-10">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-lg font-semibold text-zinc-900">Payments ({report.paid.length})</h2>
          {report.paid.length ? (
            <a href={`/admin/offerings/${offeringSlug}/enrollments/csv`} className="text-sm font-medium text-zinc-700 underline-offset-2 hover:underline">
              Download CSV
            </a>
          ) : null}
        </div>
        {report.repeatBuyers ? (
          <p className="mt-3 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-repeat-payments>
            {report.repeatBuyers === 1 ? "One buyer has" : `${report.repeatBuyers} buyers have`} paid for this course more than once
            (marked below). Refund the extra payment in Stripe, or give a credit for a later class.
          </p>
        ) : null}
        {report.paid.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-600">No payments yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
            <table className="min-w-full text-left text-sm" data-enrollments="paid">
              <thead className="border-b border-zinc-200 bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
                <tr>
                  {["Buyer", "Paid", "Amount", "Discounts", "Access until", "Status"].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {report.paid.map((r) => (
                  <tr key={r.stripeSession} className={r.status === "refunded" ? "text-zinc-500" : ""}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-zinc-900">{r.email}</div>
                      {r.name ? <div className="text-xs text-zinc-500">{r.name}</div> : null}
                      <AdminHousehold offering={offeringSlug} row={r} seats={seats} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{r.paidAt.slice(0, 10)}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {money(r.amount, r.currency)}
                      {r.listAmount !== undefined && r.listAmount !== r.amount ? (
                        <span className="ml-1 text-xs text-zinc-500 line-through">{money(r.listAmount, r.currency)}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {r.discounts.length ? r.discounts.join(", ") : "—"}
                      {r.codes.length ? <div className="text-zinc-500">codes: {r.codes.join(", ")}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{r.until ?? "no end"}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Badge status={r.status} />
                      {r.paidTimes ? (
                        <div className="mt-1 text-xs font-medium text-amber-800">Paid {r.paidTimes === 2 ? "twice" : `${r.paidTimes} times`}</div>
                      ) : null}
                      {r.refundedAt ? <div className="mt-1 text-xs">{r.refundedAt.slice(0, 10)}</div> : null}
                      {(() => {
                        const c = accessChangeFor(latestChanges, r.email, offeringSlug);
                        return c && c.at > r.paidAt ? (
                          <div className="mt-1 text-xs font-medium text-zinc-700" data-access-changed>
                            Owner {c.action === "end" ? "closed access" : `set access${c.until ? ` until ${c.until}` : ", no end"}`} {c.at.slice(0, 10)}
                          </div>
                        ) : null;
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-10" id="household">
        <h2 className="text-lg font-semibold text-zinc-900">Household members</h2>
        {resultText ? <p role="status" className="mt-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{resultText}</p> : null}
        <p className="mt-2 max-w-3xl text-sm text-zinc-600">
          {seats > 0
            ? `One payment covers ${seats === 1 ? "one household member" : `${seats} household members`} (householdSeats in offering.yaml). Payers ask on the course page; approve or add them under each payment above. Members get the payer's access and lose it with a refund.`
            : "Household members are off for this offering (householdSeats: 0)."}
        </p>
        <table className="mt-3 text-sm" data-household-stats>
          <thead className="text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              {["", "Asked", "Approved", "Declined", "Pending"].map((h) => (
                <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RELATIONS.map((rel) => (
              <tr key={rel}>
                <td className="px-3 py-1 text-zinc-700">{RELATION_LABEL[rel]}</td>
                {(["asked", "approved", "declined", "pending"] as const).map((k) => (
                  <td key={k} className="px-3 py-1 text-zinc-900">{report.householdRequests[rel][k]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {report.byDiscount.length ? (
        <section className="mt-10">
          <h2 className="text-lg font-semibold text-zinc-900">By discount</h2>
          <table className="mt-3 text-sm" data-by-discount>
            <thead className="text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                {["Discount (stacked ones together)", "Payments", "Given off"].map((h) => (
                  <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.byDiscount.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-1 text-zinc-900">{d.id}</td>
                  <td className="px-3 py-1">{d.payments}</td>
                  <td className="px-3 py-1">{sum(d.off)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {codeRows.length ? (
        <section className="mt-10">
          <h2 className="text-lg font-semibold text-zinc-900">Discount codes</h2>
          <p className="mt-1 max-w-3xl text-sm text-zinc-600">
            Links like <code className="text-xs">/p/{offeringSlug}?code=WINTER10</code>: how often they were opened, by how many browsers,
            how many people saw the code while signed in, and paid purchases with the code (typed or from a link, not refunded).
            {store ? null : " Opens aren't counted: Upstash Redis isn't set up."}
          </p>
          <table className="mt-3 text-sm" data-code-links>
            <thead className="text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                {["Code", "Link opens", "People", "Signed in", "Paid", "Top sources"].map((h) => (
                  <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {codeRows.map((r) => (
                <tr key={r.code}>
                  <td className="px-3 py-1 font-mono text-zinc-900">{r.code}</td>
                  <td className="px-3 py-1">{r.opens}</td>
                  <td className="px-3 py-1">{r.people}</td>
                  <td className="px-3 py-1">{r.signedIn}</td>
                  <td className="px-3 py-1">{r.paid}</td>
                  <td className="px-3 py-1 text-zinc-600">{topSources(r.sources).map(([h, n]) => `${h} (${n})`).join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Added by hand ({report.manual.length})</h2>
        {report.manual.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-600">Nobody in students.yaml for this offering.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-enrollments="manual">
            {report.manual.map((m) => (
              <li key={m.email} className="flex items-center justify-between gap-4 px-3 py-2">
                <span className="text-zinc-900">{m.email}</span>
                <span className="flex items-center gap-3 text-zinc-600">
                  {m.until ? `until ${m.until}` : "no end"}
                  <Badge status={m.status} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="access" className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Student access</h2>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600">
          Add a student without payment, extend or shorten their access, close it, or move it to another email (when they want to sign in
          with a different address). The latest change for an email wins over their payment, household place or <code>students.yaml</code>{" "}
          row; if they pay again later, that payment counts as usual. Closing access doesn&apos;t refund anything: refund in Stripe if needed.
        </p>
        {accessState && ACCESS_MESSAGES[accessState] ? (
          <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{ACCESS_MESSAGES[accessState]}</p>
        ) : null}
        {writable ? (
          <form action={changeAccessAction} className="mt-3 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm" data-access-form>
            <input type="hidden" name="offering" value={offeringSlug} />
            <label className="grid gap-1">
              <span className="text-zinc-700">Student&apos;s email (the one they sign in with)</span>
              <input name="email" type="email" required className="rounded border border-zinc-300 px-2 py-1" />
            </label>
            <fieldset className="grid gap-1">
              <legend className="text-zinc-700">Change</legend>
              <label className="flex flex-wrap items-center gap-2">
                <input type="radio" name="change" value="grant" defaultChecked /> Give access (add or extend), last day:
                <input name="until" type="date" className="w-44 rounded border border-zinc-300 px-2 py-1" />
                <span className="text-xs text-zinc-500">empty: no end</span>
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="change" value="end" /> Close access now
              </label>
              <label className="flex flex-wrap items-center gap-2">
                <input type="radio" name="change" value="move" /> Move access to the email:
                <input name="to" type="email" className="w-64 rounded border border-zinc-300 px-2 py-1" />
              </label>
            </fieldset>
            <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
              Save change
            </button>
          </form>
        ) : null}
        {changes.length ? (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-access-changes>
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="text-zinc-900">{c.email}</span>
                <span className="text-zinc-600">
                  {c.reason ? REASON[c.reason] : c.action === "end" ? "closed" : "access set"}
                  {c.action === "grant" ? (c.until ? ` until ${c.until}` : ", no end") : ""} · {c.at.slice(0, 10)} by {c.by}
                  {accessChangeFor(latestChanges, c.email, offeringSlug)?.id === c.id ? ` · now: ${accessNow(c.email)}` : " · replaced by a later change"}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section id="credits" className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Credits for a later class ({credits.length})</h2>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600">
          Instead of a refund: a credit belongs to one email and comes off that person&apos;s price once, automatically, after other
          discounts. If it covers the whole price, they enroll without paying. A referral reward for their purchase stays.
        </p>
        {creditState && CREDIT_MESSAGES[creditState] ? (
          <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{CREDIT_MESSAGES[creditState]}</p>
        ) : null}
        {writable ? (
          <form action={giveCreditAction} className="mt-3 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm">
            <input type="hidden" name="offering" value={offeringSlug} />
            <label className="grid gap-1">
              <span className="text-zinc-700">Student&apos;s email (the one they sign in with)</span>
              <input name="email" type="email" required className="rounded border border-zinc-300 px-2 py-1" />
            </label>
            <fieldset className="grid gap-1">
              <legend className="text-zinc-700">Credit</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" value="full" defaultChecked /> A free seat (the full price of the class they choose)
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" value="amount" /> An amount: <input name="amount" inputMode="decimal" placeholder="400" className="w-24 rounded border border-zinc-300 px-2 py-1" />
              </label>
            </fieldset>
            <label className="grid gap-1">
              <span className="text-zinc-700">For which courses</span>
              <input name="for" defaultValue="all" className="rounded border border-zinc-300 px-2 py-1" />
              <span className="text-xs text-zinc-500">&ldquo;all&rdquo; for any course of this site (also future ones), or course slugs separated by commas</span>
            </label>
            <label className="grid gap-1">
              <span className="text-zinc-700">Last day it can be used (optional)</span>
              <input name="until" type="date" className="w-44 rounded border border-zinc-300 px-2 py-1" />
            </label>
            <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
              Give credit
            </button>
          </form>
        ) : null}
        {credits.length ? (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-credits>
            {credits.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="text-zinc-900">{c.email}</span>
                <span className="text-zinc-600">
                  {c.percent !== undefined ? (c.percent === 100 ? "free seat" : `${c.percent}%`) : money(c.amount, c.currency)} ·{" "}
                  {c.offerings === "all" ? "any course" : c.offerings.join(", ")}
                  {c.until ? ` · until ${c.until}` : ""} · given {c.createdAt.slice(0, 10)} · {used.has(c.id) ? "used" : "not used yet"}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </main>
  );
}
