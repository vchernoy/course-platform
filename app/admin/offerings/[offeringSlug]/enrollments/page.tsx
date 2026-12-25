import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAccessChanges, loadAccountNames, loadAllEnrollmentRecords, loadCredits, loadHouseholdEvents, loadHouseholds, usedCreditIds } from "@/lib/enrollment-records";
import { accessChangeFor, latestAccessChanges, type AccessChange } from "@/lib/access-changes";
import { changeAccessAction } from "@/lib/access-actions";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { giveCreditAction } from "@/lib/credit-actions";
import { createDiscountCodeAction, stopDiscountCodeAction } from "@/lib/discount-code-actions";
import { liveUses } from "@/lib/discount-live-uses";
import { discountUses, loadDiscountsForCustomer } from "@/lib/discounts-load";
import type { DiscountRule } from "@/lib/discounts";
import { enrollmentReport, type EnrollmentStatus, type PaidRow } from "@/lib/enrollments-report";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { AdminHostedHouseholds, AdminHousehold, type EndedRewardNote } from "@/components/admin/AdminHousehold";
import { loadReferralRewards } from "@/lib/referral-payouts";
import { rewardsEndedByApproval } from "@/lib/referral-household";
import { Person } from "@/components/admin/Person";
import { PromoCodeInput } from "@/components/admin/PromoCodeInput";
import { nameOf, personNames } from "@/lib/person-names";
import { loadPastStudents } from "@/lib/past-students";
import { hostedHouseholdsOf } from "@/lib/household-hosted";
import { householdSeats, RELATION_LABEL, RELATIONS } from "@/lib/household";
import { ACCESS_MESSAGES, CREDIT_MESSAGES, DISCOUNT_MESSAGES, householdResultText, WELCOME_MESSAGES } from "@/lib/admin-messages";
import { isSafeSlug } from "@/lib/slug";
import { codeLinkRows, readCodeStats, type CodeLinkRow } from "@/lib/code-link-stats";
import { statsStore, topSources } from "@/lib/referral-stats";
import { loadManualStudentsForCustomer, loadStudentsForCustomer, studentAccessUntil, studentAllowsOffering, todayUtc } from "@/lib/students";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams?: Promise<{ household?: string | string[]; credit?: string; access?: string; welcome?: string; discount?: string }> };

export const metadata: Metadata = { title: "Enrollments · Admin", robots: { index: false, follow: false } };

const STATUS: Record<EnrollmentStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-50 text-emerald-900 border-emerald-200" },
  expired: { label: "Expired", className: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  refunded: { label: "Refunded", className: "bg-amber-50 text-amber-900 border-amber-200" },
  disputed: { label: "Payment disputed", className: "bg-red-50 text-red-900 border-red-200" },
};

function Badge({ status }: { status: EnrollmentStatus }) {
  const s = STATUS[status];
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${s.className}`}>{s.label}</span>;
}

/** Owners only: who bought this offering, for how much, with which discounts; refunds; manual students. */
function discountValue(d: DiscountRule, money: (minor: number | undefined, currency?: string) => string, currency: string): string {
  return [d.percent !== undefined ? `${d.percent}%` : null, d.amountMinor !== undefined ? money(d.amountMinor, currency) : null].filter(Boolean).join(" + ");
}

function discountStatus(d: DiscountRule, uses: number, nowMs: number, stopped: boolean): string {
  if (stopped && d.endsMs !== undefined && d.endsMs <= nowMs) return "stopped";
  if (d.endsMs !== undefined && d.endsMs <= nowMs) return "ended";
  if (d.startsMs !== undefined && d.startsMs > nowMs) return "not started yet";
  if (d.maxUses !== undefined && uses >= d.maxUses) return "used up";
  return "active";
}

type DiscountRow = { rule: DiscountRule; uses: number; status: string; admin?: { by: string; createdAt: string } };

/** Every discount that can apply to this course (discounts.yaml rules and those made here), with uses and status now. */
async function discountRowsFor(customer: string, offeringSlug: string): Promise<{ rows: DiscountRow[]; error: boolean }> {
  try {
    const loaded = loadDiscountsForCustomer(customer);
    const admin = new Map(loaded.adminCodes.map((c) => [c.id, c]));
    const { usesById } = discountUses(customer, await liveUses(customer, offeringSlug));
    const nowMs = Date.now();
    const rows = loaded.config.discounts
      .filter((d) => d.offerings === "all" || d.offerings.includes(offeringSlug))
      .map((rule) => {
        const a = admin.get(rule.id);
        const uses = usesById.get(rule.id) ?? 0;
        return { rule, uses, status: discountStatus(rule, uses, nowMs, Boolean(a?.stoppedAt)), ...(a ? { admin: { by: a.by, createdAt: a.createdAt } } : {}) };
      });
    return { rows, error: false };
  } catch (e) {
    console.error(`[discounts] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
    return { rows: [], error: true };
  }
}

/**
 * Per payment with a pending household request, and per requested email: the unpaid referral rewards
 * approving it would end (#24). A reward for a course whose payments this admin may not see is
 * mentioned without its details. Empty when the referral settings can't be read.
 */
function rewardsEndedByRequests(customer: string, offering: string, admin: string | undefined, paid: readonly PaidRow[], payments: ReturnType<typeof loadAllEnrollmentRecords>): Map<string, Map<string, EndedRewardNote[]>> {
  const out = new Map<string, Map<string, EndedRewardNote[]>>();
  const asked = paid.filter((r) => r.status !== "refunded" && r.status !== "disputed" && r.household.pending.length);
  if (!asked.length) return out;
  try {
    const rewards = loadReferralRewards(customer);
    const events = loadHouseholdEvents(customer);
    for (const r of asked) {
      const byEmail = new Map<string, EndedRewardNote[]>();
      for (const p of r.household.pending) {
        const ended = rewardsEndedByApproval({ events, payments, rewards, request: { stripeSession: r.stripeSession, offering, email: p.email } });
        if (ended.length) byEmail.set(p.email, ended.map((e) => (canAdminSeeEnrollments(admin, e.offering) ? e : null)));
      }
      if (byEmail.size) out.set(r.stripeSession, byEmail);
    }
  } catch (e) {
    console.error(`[referral-rewards] ${offering}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}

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
  const welcomeState = query.welcome;
  const discountState = query.discount;
  if (!isSafeSlug(offeringSlug)) notFound();
  const admin = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(admin, offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();

  const allRecords = loadAllEnrollmentRecords(customer);
  const names = personNames(allRecords, loadPastStudents(customer), loadAccountNames(customer));
  const report = enrollmentReport(offeringSlug, allRecords, loadManualStudentsForCustomer(customer), todayUtc(), loadHouseholds(customer));
  const endsRewards = rewardsEndedByRequests(customer, offeringSlug, admin, report.paid, allRecords);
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
  const { rows: discountRows, error: discountsError } = await discountRowsFor(customer, offeringSlug);
  const currency = offering.enrollment?.currency ?? "usd";
  const dayOf = (ms: number | undefined, endOfDay = false) => (ms === undefined ? null : new Date(endOfDay ? ms - 1 : ms).toISOString().slice(0, 10));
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
  const hosted = hostedHouseholdsOf(customer, offeringSlug, today);
  const hostedMembers = hosted.filter((h) => h.active).reduce((n, h) => n + h.members.length, 0);
  const result = typeof householdResult === "string" ? householdResult : undefined;
  const resultText = householdResultText(result);

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Enrollments
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Enrollments</h1>
      <p className="mt-1 text-sm">
        <Link href={`/admin/offerings/${offeringSlug}/students`} className="text-zinc-900 underline underline-offset-2">
          Try the new Students table
        </Link>{" "}
        <span className="text-zinc-500">: everyone in one list, with filters.</span>
      </p>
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
          ...(report.counts.disputed ? [["Payment disputed, access paused", report.counts.disputed]] : []),
          ["Added by hand", report.counts.manualActive],
          ["Household members", report.counts.householdMembers + hostedMembers],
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
        {report.counts.disputed ? (
          <p className="mt-3 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-disputed-payments>
            {report.counts.disputed === 1 ? "One payment is" : `${report.counts.disputed} payments are`} disputed (marked below): the buyer asked their bank for the money
            back. Access from it is paused, for its household too, and comes back by itself if you win. Answer or accept the dispute in
            Stripe. To let the buyer in meanwhile, give them access by hand below.
          </p>
        ) : null}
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
                      {(r.name ?? nameOf(names, r.email)) ? <div className="text-xs text-zinc-500">{r.name ?? nameOf(names, r.email)}</div> : null}
                      <AdminHousehold offering={offeringSlug} row={r} seats={seats} names={names} endsRewards={endsRewards.get(r.stripeSession)} />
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
                      {r.dispute ? (
                        <div className="mt-1 text-xs" data-dispute>
                          {r.status === "disputed" ? `Access paused since ${r.dispute.since.slice(0, 10)}` : "Dispute lost"}
                          <br />
                          {r.dispute.id}
                        </div>
                      ) : null}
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
            ? `One payment covers ${seats === 1 ? "one household member" : `${seats} household members`} (householdSeats in offering.yaml). Payers ask on the course page; approve or add them under each payment above. Members get the payer's access and lose it with a refund, or while the payment is disputed.`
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
        <AdminHostedHouseholds
          offering={offeringSlug}
          seats={seats}
          names={names}
          households={hosted.map((h) => ({
            key: h.key,
            host: h.host,
            hostAccess: h.active ? `has access${h.until ? ` until ${h.until}` : ""}` : "no access now (members have none either)",
            members: h.members.map((m) => ({ email: m.email, relation: m.relation, approvedAt: m.approvedAt })),
          }))}
        />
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

      <section id="discounts" className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Promo codes and discounts ({discountRows.length})</h2>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600">
          Every discount that can apply to this course: from <code>config/discounts.yaml</code> and those made here. A promo code is
          typed at checkout or comes in a link like <code className="text-xs">/p/{offeringSlug}?code=WINTER10</code>; a discount
          without a code applies by itself to the listed emails. Unlike a credit, a discount can be used again (up to its limits),
          and the price never goes below $1. Uses count paid purchases (not refunded ones).
        </p>
        {discountState && DISCOUNT_MESSAGES[discountState] ? (
          <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{DISCOUNT_MESSAGES[discountState]}</p>
        ) : null}
        {discountsError ? (
          <p className="mt-2 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">config/discounts.yaml has an error, so discounts can&apos;t be shown (see the logs).</p>
        ) : null}
        {discountRows.length ? (
          <table className="mt-3 text-sm" data-discounts>
            <thead className="text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                {["Code", "Discount", "For", "Dates", "Uses", "Status", "Made", ""].map((h, i) => (
                  <th key={i} className="px-3 py-1 text-left font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {discountRows.map(({ rule: d, admin, uses, status }) => {
                const who = "everyone" in d.who && d.who.everyone ? "everyone" : [...d.who.emails.map((e) => <Person key={e} email={e} names={names} />), ...d.who.groups.map((g) => `group ${g}`)];
                const from = dayOf(d.startsMs);
                const until = dayOf(d.endsMs, true);
                return (
                  <tr key={d.id} className="align-top">
                    <td className="px-3 py-1">
                      {d.code ? <span className="font-mono text-zinc-900">{d.code}</span> : <span className="text-zinc-600">automatic</span>}
                      {d.label !== d.id ? <div className="text-xs text-zinc-500">{d.label}</div> : null}
                      {d.code ? <div className="text-xs text-zinc-500">/p/{offeringSlug}?code={d.code}</div> : null}
                    </td>
                    <td className="px-3 py-1">{discountValue(d, money, currency)}</td>
                    <td className="max-w-xs px-3 py-1 text-zinc-700">
                      {typeof who === "string" ? who : who.map((w, i) => <span key={i}>{i ? ", " : null}{w}</span>)}
                      {d.offerings === "all" ? " · all courses" : d.offerings.length > 1 ? ` · ${d.offerings.length} courses` : ""}
                    </td>
                    <td className="px-3 py-1 text-zinc-600">{from || until ? `${from ?? "…"} – ${until ?? "…"}` : "any time"}</td>
                    <td className="px-3 py-1">
                      {uses}
                      {d.maxUses !== undefined ? ` of ${d.maxUses}` : ""}
                      {d.maxUsesPerUser !== undefined ? <div className="text-xs text-zinc-500">{d.maxUsesPerUser} per person</div> : null}
                    </td>
                    <td className="px-3 py-1">{status}</td>
                    <td className="px-3 py-1 text-xs text-zinc-500">{admin ? `${admin.createdAt.slice(0, 10)} by ${admin.by}` : "discounts.yaml"}</td>
                    <td className="px-3 py-1">
                      {admin && writable && status !== "stopped" && status !== "ended" ? (
                        <form action={stopDiscountCodeAction}>
                          <input type="hidden" name="offering" value={offeringSlug} />
                          <input type="hidden" name="id" value={d.id} />
                          <button type="submit" className="rounded border border-zinc-300 px-2 py-0.5 text-xs hover:bg-zinc-100">
                            Stop
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
        {writable ? (
          <form action={createDiscountCodeAction} className="mt-4 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm" data-discount-form>
            <input type="hidden" name="offering" value={offeringSlug} />
            <p className="font-medium text-zinc-900">New promo code or discount</p>
            <div className="grid gap-1">
              <label htmlFor="promo-code" className="text-zinc-700">
                Promo code
              </label>
              <PromoCodeInput id="promo-code" />
              <span className="text-xs text-zinc-500">
                8–64 letters, digits, - or _ (from 4 when only the emails below can use it). A promo code works only when the buyer types it or opens a link with it. Empty: a discount
                without a code, applied by itself to the emails below.
              </span>
            </div>
            <fieldset className="grid gap-1">
              <legend className="text-zinc-700">Discount</legend>
              <span className="flex flex-wrap items-center gap-3">
                <input name="value" inputMode="decimal" required placeholder="15" className="w-24 rounded border border-zinc-300 px-2 py-1" />
                <label className="flex items-center gap-1">
                  <input type="radio" name="kind" value="percent" defaultChecked /> % off
                </label>
                <label className="flex items-center gap-1">
                  <input type="radio" name="kind" value="amount" /> {currency.toUpperCase()} off
                </label>
              </span>
            </fieldset>
            <fieldset className="grid gap-1">
              <legend className="text-zinc-700">Who can use it</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="who" value="everyone" defaultChecked /> Anyone with the code
              </label>
              <label className="flex flex-wrap items-center gap-2">
                <input type="radio" name="who" value="emails" /> Only these emails:
                <input name="emails" placeholder="pat@mail.net, kim@mail.net" className="min-w-64 flex-1 rounded border border-zinc-300 px-2 py-1" />
              </label>
            </fieldset>
            <fieldset className="grid gap-1">
              <legend className="text-zinc-700">For</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="for" value="this" defaultChecked /> This course
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="for" value="all" /> All courses of this site (also future ones)
              </label>
            </fieldset>
            <span className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                From <input name="from" type="date" className="w-40 rounded border border-zinc-300 px-2 py-1" />
              </label>
              <label className="flex items-center gap-2">
                Last day <input name="until" type="date" className="w-40 rounded border border-zinc-300 px-2 py-1" />
              </label>
              <span className="text-xs text-zinc-500">empty: from now, no end</span>
            </span>
            <span className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                Uses in total <input name="maxUses" inputMode="numeric" placeholder="no limit" className="w-24 rounded border border-zinc-300 px-2 py-1" />
              </label>
              <label className="flex items-center gap-2">
                Per person <input name="maxUsesPerUser" inputMode="numeric" defaultValue="1" className="w-16 rounded border border-zinc-300 px-2 py-1" />
              </label>
            </span>
            <label className="grid gap-1">
              <span className="text-zinc-700">Name the buyer sees next to the price (optional)</span>
              <input name="label" maxLength={80} placeholder="Winter discount" className="rounded border border-zinc-300 px-2 py-1" />
            </label>
            <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
              Save
            </button>
          </form>
        ) : null}
      </section>

      {codeRows.length ? (
        <section className="mt-10">
          <h2 className="text-lg font-semibold text-zinc-900">Promo code links</h2>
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
                <Person email={m.email} names={names} className="text-zinc-900" />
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
          <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">
            {ACCESS_MESSAGES[accessState]}
            {welcomeState && WELCOME_MESSAGES[welcomeState] ? ` ${WELCOME_MESSAGES[welcomeState]}` : ""}
          </p>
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
            <label className="flex items-start gap-2">
              <input type="checkbox" name="welcome" defaultChecked className="mt-1" />
              <span>
                Send the welcome email (the same one a buyer gets: link to the course, how to sign in, next live session). For
                &ldquo;Give access&rdquo; it goes to the email above, for &ldquo;Move&rdquo; to the new email. Untick it when you only extend
                access.
              </span>
            </label>
            <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
              Save change
            </button>
          </form>
        ) : null}
        {changes.length ? (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-access-changes>
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <Person email={c.email} names={names} className="text-zinc-900" />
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
                <Person email={c.email} names={names} className="text-zinc-900" />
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
