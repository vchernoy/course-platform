import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { listCustomerIds, customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { formatMoney, isPublicOfferingLanding, listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { requestOrigin } from "@/lib/request-origin";
import { referralCode, referralReport, referralSecret, type ReferralRow } from "@/lib/referrals";
import { loadReferralPayouts } from "@/lib/enrollment-records";
import { offeringStartMs } from "@/lib/referral-payouts";
import { rateNow, referralRewards, rewardTotals, type RewardRow } from "@/lib/referral-rewards";
import { getCurrentUserEmail } from "@/lib/authz";
import { loadReferralSettings, mayShare } from "@/lib/referral-profile";
import { rewardsFor, rulesFor, type ReferralSettings } from "@/lib/referral-settings";
import { coursesWithClicks, NO_STATS, readStats, statsStore, type LinkStats } from "@/lib/referral-stats";

export const metadata: Metadata = { title: "Share a course", robots: { index: false, follow: false } };

function money(byCur: Record<string, number>): string {
  const parts = Object.entries(byCur).map(([cur, minor]) => formatMoney(minor / 100, cur));
  return parts.length ? parts.join(" + ") : "—";
}

/** "$20 paid · $40 due · $20 coming" (refunded purchases earn nothing and aren't listed). */
function rewardsText(rows: readonly RewardRow[]): string {
  const t = rewardTotals(rows);
  const parts = [
    Object.keys(t.paid).length ? `${money(t.paid)} paid` : "",
    Object.keys(t.due).length ? `${money(t.due)} due` : "",
    Object.keys(t.holding).length ? `${money(t.holding)} coming` : "",
  ].filter(Boolean);
  return parts.join(" · ") || "—";
}

/**
 * "Share a course" (#24): the user's own referral link for every open course their link counts for
 * (config/referrals.yaml: enrolled students by default, plus approved promoters), and what came of
 * their links: clicks, sign-ups, purchases. Only counts: never who clicked or bought.
 */
export default async function ReferralsPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/referrals");
  const secret = referralSecret();
  const code = secret ? referralCode(secret, userId) : null;
  const origin = await requestOrigin();
  const email = await getCurrentUserEmail();
  const settingsOf = new Map<string, ReferralSettings | null>();
  const settingsFor = (customer: string) => {
    if (!settingsOf.has(customer)) {
      try {
        settingsOf.set(customer, loadReferralSettings(customer));
      } catch (e) {
        console.error(`[referrals] ${customer}: ${e instanceof Error ? e.message : String(e)}`);
        settingsOf.set(customer, null);
      }
    }
    return settingsOf.get(customer)!;
  };

  let notEligible = 0;
  const open = listOfferingSlugs().flatMap((slug) => {
    try {
      const o = loadOffering(slug);
      // Listed publicly (not unlisted), released, and sold through platform checkout: the only flow
      // that carries the referral to the payment.
      const listed = o.visibility === "public" && isPublicOfferingLanding(o) && offeringReleased(o);
      return listed && o.enrollment?.status === "open" && o.enrollment.amount !== undefined ? [{ slug, title: o.title }] : [];
    } catch {
      return [];
    }
  });
  const courses = open.flatMap((c) => {
    const customer = customerOfOffering(c.slug);
    const settings = customer ? settingsFor(customer) : null;
    if (!customer || !settings || !mayShare(customer, c.slug, { email: email ?? null, userId }, settings)) {
      notEligible++;
      return [];
    }
    const rw = rewardsFor(settings, c.slug);
    const currency = (() => {
      try {
        return loadOffering(c.slug).enrollment?.currency ?? "usd";
      } catch {
        return "usd";
      }
    })();
    return [{ ...c, windowDays: rulesFor(settings, c.slug).windowDays, referrerGets: rateNow(rw.referrer), friendGets: rateNow(rw.referred), currency }];
  });

  const mine = new Map<string, ReferralRow>();
  const myRewards = new Map<string, RewardRow[]>();
  for (const customer of listCustomerIds()) {
    const records = loadAllEnrollmentRecords(customer);
    for (const row of referralReport(records)) if (row.referrer === userId) mine.set(row.offering, row);
    const settings: ReferralSettings | null = records.some((x) => x.referredBy === userId) ? settingsFor(customer) : null;
    if (!settings) continue;
    const rows: RewardRow[] = referralRewards(records, loadReferralPayouts(customer), (o) => rewardsFor(settings, o), undefined, offeringStartMs);
    for (const r of rows) {
      if (r.referrer === userId) myRewards.set(r.offering, [...(myRewards.get(r.offering) ?? []), r]);
    }
  }
  const store = statsStore();
  const stats = new Map<string, LinkStats>();
  // Every course with activity, also after enrollment closed or sharing stopped.
  const withClicks = store ? await coursesWithClicks(store, userId).catch(() => [] as string[]) : [];
  for (const slug of new Set([...courses.map((c) => c.slug), ...mine.keys(), ...withClicks])) {
    try {
      stats.set(slug, store ? await readStats(store, slug, userId) : NO_STATS);
    } catch {
      stats.set(slug, NO_STATS);
    }
  }
  const titleOf = (slug: string) => {
    try {
      return customerOfOffering(slug) ? loadOffering(slug).title : slug;
    } catch {
      return slug;
    }
  };

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <p className="text-sm text-zinc-500">
        <Link href="/dashboard" className="underline-offset-2 hover:underline">
          Dashboard
        </Link>{" "}
        / Share a course
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Share a course</h1>
      <p className="mt-2 text-sm text-zinc-700">
        Your own link to each course. When someone new opens it and enrolls within the number of days shown, the purchase counts as your
        referral. If they opened someone else&apos;s link first, that one may count instead.
      </p>
      <p className="mt-2 text-sm text-zinc-700">
        If you get anything for referrals, say so when you share the link (for example, &ldquo;I may get a reward if you sign up&rdquo;).
      </p>

      {!code ? (
        <p className="mt-6 text-sm text-red-700">Referral links aren&apos;t set up on this site yet.</p>
      ) : courses.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">
          {notEligible ? "Links appear here for the courses you're enrolled in." : "No course is open for enrollment right now."}
        </p>
      ) : (
        <ul className="mt-6 space-y-4">
          {courses.map((c) => {
            const link = `${origin}/p/${c.slug}?ref=${code}`;
            return (
              <li key={c.slug} className="rounded-lg border border-zinc-200 bg-white p-4">
                <p className="font-medium text-zinc-900">{c.title}</p>
                <p className="text-xs text-zinc-500">Counts purchases within {c.windowDays} days of a click.</p>
                {c.friendGets > 0 || c.referrerGets > 0 ? (
                  <p className="mt-1 text-xs text-zinc-600">
                    {c.friendGets > 0 ? `A new student who enrolls through your link gets ${formatMoney(c.friendGets / 100, c.currency)} off. ` : ""}
                    {c.referrerGets > 0
                      ? `You get up to ${formatMoney(c.referrerGets / 100, c.currency)} for each, after the refund window: back onto your own payment, or paid to you.`
                      : ""}
                  </p>
                ) : null}
                <label className="mt-2 block text-xs text-zinc-600" htmlFor={`ref-${c.slug}`}>
                  Your link
                </label>
                <input id={`ref-${c.slug}`} readOnly value={link} className="mt-1 w-full rounded border border-zinc-300 bg-zinc-50 px-2 py-1 font-mono text-xs" />
              </li>
            );
          })}
        </ul>
      )}

      <h2 className="mt-10 text-lg font-semibold text-zinc-900">Your referrals</h2>
      {stats.size === 0 ? (
        <p className="mt-2 text-sm text-zinc-600">None yet.</p>
      ) : (
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="py-1 pr-4 font-medium">Course</th>
              <th className="py-1 pr-4 font-medium">Clicks</th>
              <th className="py-1 pr-4 font-medium">People</th>
              <th className="py-1 pr-4 font-medium">Signed up</th>
              <th className="py-1 pr-4 font-medium">Paid</th>
              <th className="py-1 pr-4 font-medium">They paid</th>
              <th className="py-1 font-medium">Your rewards</th>
            </tr>
          </thead>
          <tbody>
            {[...new Set([...stats.keys(), ...myRewards.keys()])].map((slug) => [slug, stats.get(slug) ?? NO_STATS] as const).map(([slug, st]) => {
              const r = mine.get(slug);
              return (
                <tr key={slug} className="border-t border-zinc-200">
                  <td className="py-2 pr-4">{titleOf(slug)}</td>
                  <td className="py-2 pr-4">{st.clicks}</td>
                  <td className="py-2 pr-4">{st.unique}</td>
                  <td className="py-2 pr-4">{st.signups}</td>
                  <td className="py-2 pr-4">{r?.paid ?? 0}</td>
                  <td className="py-2 pr-4">{r ? money(r.amountMinor) : "—"}</td>
                  <td className="py-2">{rewardsText(myRewards.get(slug) ?? [])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-xs text-zinc-500">
        Clicks from link previews and bots aren&apos;t counted; &ldquo;People&rdquo; is an estimate of different browsers. A purchase counts
        once it&apos;s past the refund window; then its reward is paid (rewards show as coming, due, then paid). New purchases show here
        within about 15 minutes.
      </p>
    </main>
  );
}
