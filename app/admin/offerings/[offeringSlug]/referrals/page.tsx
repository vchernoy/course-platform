import Link from "next/link";
import type { Metadata } from "next";
import { clerkClient } from "@clerk/nextjs/server";
import { forbidden, notFound } from "next/navigation";
import { accountName } from "@/lib/account-name";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { Person } from "@/components/admin/Person";
import { personNames } from "@/lib/person-names";
import { loadPastStudents } from "@/lib/past-students";
import { loadAccountNames, loadAllEnrollmentRecords, type AccountName } from "@/lib/enrollment-records";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { referralReport, REFERRAL_HOLD_DAYS, type ReferralRow } from "@/lib/referrals";
import { loadReferralSettings } from "@/lib/referral-profile";
import { rewardsFor, rulesFor, type ReferralSettings } from "@/lib/referral-settings";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { loadReferralRewards } from "@/lib/referral-payouts";
import { cashbackCandidates, rewardByHand } from "@/lib/referral-rewards";
import { ReferralRewardsSection, rewardNoticeText, rewardToConfirm } from "@/components/admin/ReferralRewards";
import { NO_STATS, readStats, referrersWithClicks, statsStore, topSources, type LinkStats } from "@/lib/referral-stats";
import { normalizeEmail } from "@/lib/students";
import { isSafeSlug } from "@/lib/slug";
import { fileErrorText } from "@/lib/yaml-error-text";

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams: Promise<{ paid?: string; why?: string; n?: string; left?: string; failed?: string; nolock?: string; household?: string; unchecked?: string; for?: string }>;
};

export const metadata: Metadata = { title: "Referrals · Admin", robots: { index: false, follow: false } };

function money(byCur: Record<string, number>): string {
  const parts = Object.entries(byCur).map(([cur, minor]) => formatMoney(minor / 100, cur));
  return parts.length ? parts.join(" + ") : "—";
}

/**
 * Owners: what each referrer's link did for this offering (#24): clicks, people, sign-ups, where the
 * clicks came from, and paid / refunded / settled purchases, for working out rewards by hand.
 */
export default async function AdminReferralsPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const sp = await searchParams;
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
  let settings: ReferralSettings | null = null;
  let settingsError: string | null = null;
  try {
    settings = loadReferralSettings(customer);
  } catch (e) {
    settingsError = fileErrorText(e);
  }
  const rules = settings ? rulesFor(settings, offeringSlug) : null;
  const rewardRules = settings ? rewardsFor(settings, offeringSlug) : null;
  const holdDays = rewardRules?.holdDays ?? REFERRAL_HOLD_DAYS;

  const records = loadAllEnrollmentRecords(customer);
  const paidRows = new Map<string, ReferralRow>();
  for (const r of referralReport(records, undefined, holdDays)) if (r.offering === offeringSlug) paidRows.set(r.referrer, r);
  const allRewards = settings ? loadReferralRewards(customer, undefined, settings) : [];
  const rewards = allRewards.filter((r) => r.offering === offeringSlug);
  // What the referrer owes back spans the customer's courses, so this reads all the rewards.
  const byHand = new Map(rewards.map((r) => [r.referredSession, rewardByHand(allRewards, r)?.amountMinor ?? 0] as const).filter(([, minor]) => minor > 0));
  // Due rewards whose referrer has no recent platform payment (alumni of another platform,
  // promoters): cashback can't go anywhere, so a credit for a later class is offered first.
  const noCashback = new Set(
    rewards
      .filter((r) => r.status === "due" && cashbackCandidates(records, r.referrer, r.currency, rewardRules?.cashbackDays ?? 0).length === 0)
      .map((r) => r.referredSession)
  );
  const writable = enrollmentsWritable(customer);

  const store = statsStore();
  const stats = new Map<string, LinkStats>();
  let statsError = false;
  if (store) {
    try {
      const ids = new Set([...paidRows.keys(), ...(await referrersWithClicks(store, offeringSlug))]);
      await Promise.all([...ids].map(async (id) => stats.set(id, await readStats(store, offeringSlug, id))));
    } catch {
      statsError = true;
    }
  }
  const referrers = [...new Set([...paidRows.keys(), ...stats.keys(), ...rewards.map((r) => r.referrer)])];

  const emails = new Map<string, string>();
  const accounts: AccountName[] = [];
  if (referrers.length) {
    try {
      const { data } = await (await clerkClient()).users.getUserList({ userId: referrers, limit: 500 });
      for (const u of data) {
        if (!u.primaryEmailAddress) continue;
        const email = u.primaryEmailAddress.emailAddress;
        emails.set(u.id, email);
        const name = accountName(u);
        if (name) accounts.push({ email, name });
      }
    } catch {
      // Clerk unreachable: show the user ids.
    }
  }
  const names = personNames(records, loadPastStudents(customer), [...loadAccountNames(customer), ...accounts]);
  const rows = referrers
    .map((id) => ({ id, email: emails.get(id), st: stats.get(id) ?? NO_STATS, paid: paidRows.get(id) }))
    .sort((a, b) => (b.paid?.paid ?? 0) - (a.paid?.paid ?? 0) || b.st.clicks - a.st.clicks || a.id.localeCompare(b.id));
  const disabled = (email?: string) => Boolean(email && settings?.disabled.includes(normalizeEmail(email)));
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((100 * n) / d)}%` : "—");

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Referrals
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Referrals</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        What each referral link did for this course (Dashboard → Share a course). Self-referrals and buyers who aren&apos;t new
        aren&apos;t counted. &ldquo;Settled&rdquo; purchases are past the {holdDays}-day hold (the refund window).
      </p>
      {rules ? (
        <p className="mt-2 max-w-3xl text-xs text-zinc-500">
          Settings (config/referrals.yaml): the {rules.attribution} click counts, within {rules.windowDays} days; links for{" "}
          {{ enrolled: "students of this course", enrolledAny: "students of any course", approved: "approved promoters only", anyone: "anyone signed in" }[rules.share]}
          {rules.share !== "anyone" && rules.share !== "approved" ? " and approved promoters" : ""}; buyers must be{" "}
          {rules.eligible === "newAccounts" ? "new accounts (signed up after the click)" : "new to this course"}.
        </p>
      ) : (
        <p className="mt-2 text-sm text-red-700">config/referrals.yaml has an error: {settingsError}</p>
      )}
      {!store ? (
        <p className="mt-2 text-xs text-zinc-500">Click counting is off: no Upstash Redis is connected to this deployment.</p>
      ) : statsError ? (
        <p className="mt-2 text-xs text-red-700">Click counts couldn&apos;t be loaded right now.</p>
      ) : null}
      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">No referrals yet.</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-zinc-500">
              <tr>
                <th className="py-1 pr-4 font-medium">Referrer</th>
                <th className="py-1 pr-4 font-medium">Clicks</th>
                <th className="py-1 pr-4 font-medium">People</th>
                <th className="py-1 pr-4 font-medium">Signed up</th>
                <th className="py-1 pr-4 font-medium">Paid</th>
                <th className="py-1 pr-4 font-medium">People → paid</th>
                <th className="py-1 pr-4 font-medium">Refunded</th>
                <th className="py-1 pr-4 font-medium">Paid amount</th>
                <th className="py-1 pr-4 font-medium">Settled</th>
                <th className="py-1 pr-4 font-medium">Settled amount</th>
                <th className="py-1 font-medium">Top sources</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, email, st, paid }) => (
                <tr key={id} className="border-t border-zinc-200 align-top">
                  <td className="py-2 pr-4">
                    {email ? <Person email={email} names={names} /> : id}
                    {disabled(email) ? <span className="ml-1 text-xs text-red-700">(disabled)</span> : null}
                  </td>
                  <td className="py-2 pr-4">{st.clicks}</td>
                  <td className="py-2 pr-4">{st.unique}</td>
                  <td className="py-2 pr-4">{st.signups}</td>
                  <td className="py-2 pr-4">{paid?.paid ?? 0}</td>
                  <td className="py-2 pr-4">{pct(paid?.paid ?? 0, st.unique)}</td>
                  <td className="py-2 pr-4">{paid?.refunded ?? 0}</td>
                  <td className="py-2 pr-4">{paid ? money(paid.amountMinor) : "—"}</td>
                  <td className="py-2 pr-4">{paid?.settled ?? 0}</td>
                  <td className="py-2 pr-4">{paid ? money(paid.settledAmountMinor) : "—"}</td>
                  <td className="py-2 text-xs text-zinc-600">
                    {topSources(st.sources).map(([host, n]) => `${host} (${n})`).join(", ") || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReferralRewardsSection
        offeringSlug={offeringSlug}
        rewards={rewards}
        rewardRules={rewardRules}
        emails={emails}
        names={names}
        writable={writable}
        notice={sp.paid ? rewardNoticeText(sp) : null}
        currency={offering.enrollment?.currency ?? "usd"}
        noCashback={noCashback}
        byHand={byHand}
        toConfirm={rewardToConfirm(sp)}
      />
      <p className="mt-3 max-w-3xl text-xs text-zinc-500">
        To stop a link from counting, add the person&apos;s email under <code>disabled:</code> in config/referrals.yaml. Clicks from link
        previews and bots aren&apos;t counted; &ldquo;People&rdquo; is an estimate of different browsers.
      </p>
    </main>
  );
}
