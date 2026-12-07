import Link from "next/link";
import type { Metadata } from "next";
import { clerkClient } from "@clerk/nextjs/server";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { referralReport, REFERRAL_HOLD_DAYS, type ReferralRow } from "@/lib/referrals";
import { loadReferralSettings } from "@/lib/referral-profile";
import { rewardsFor, rulesFor, type ReferralSettings, type RewardRules } from "@/lib/referral-settings";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { loadReferralRewards } from "@/lib/referral-payouts";
import { rateNow, type RewardRow } from "@/lib/referral-rewards";
import { payDueCashbacksAction, payReferralRewardAction } from "@/lib/referral-reward-actions";
import { NO_STATS, readStats, referrersWithClicks, statsStore, topSources, type LinkStats } from "@/lib/referral-stats";
import { normalizeEmail } from "@/lib/students";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams: Promise<{ paid?: string; why?: string; n?: string; left?: string; failed?: string; nolock?: string }>;
};

const PAID_MESSAGES: Record<string, string> = {
  cashback: "Paid as cashback (a partial refund on the referrer's own payment).",
  manual: "Recorded as paid by hand.",
  offset: "Nothing to send: the whole reward went against an earlier refunded referral. Recorded.",
  already: "That reward was already paid; its record is in place.",
  pending: "Stripe is still processing that cashback; it is recorded once it succeeds. Try again in a few minutes.",
  "not-due": "That reward isn't due (still in the hold, refunded, or not found).",
  "no-cashback": "Couldn't pay it as cashback",
  "no-lock":
    "Cashback payouts need Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN), so two payouts can't run at once and pay twice. Nothing was paid. Connect Redis, or pay by hand and mark it paid.",
  unavailable: "Paying rewards isn't available right now",
  error: "Something went wrong; nothing was recorded. Check the logs before trying again.",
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
    settingsError = e instanceof Error ? e.message : String(e);
  }
  const rules = settings ? rulesFor(settings, offeringSlug) : null;
  const rewardRules = settings ? rewardsFor(settings, offeringSlug) : null;
  const holdDays = rewardRules?.holdDays ?? REFERRAL_HOLD_DAYS;

  const paidRows = new Map<string, ReferralRow>();
  for (const r of referralReport(loadAllEnrollmentRecords(customer), undefined, holdDays)) if (r.offering === offeringSlug) paidRows.set(r.referrer, r);
  const rewards = settings ? loadReferralRewards(customer, undefined, settings).filter((r) => r.offering === offeringSlug) : [];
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
  if (referrers.length) {
    try {
      const { data } = await (await clerkClient()).users.getUserList({ userId: referrers, limit: 500 });
      for (const u of data) if (u.primaryEmailAddress) emails.set(u.id, u.primaryEmailAddress.emailAddress);
    } catch {
      // Clerk unreachable: show the user ids.
    }
  }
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
                    {email ?? id}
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
      <RewardsSection
        offeringSlug={offeringSlug}
        rewards={rewards}
        rewardRules={rewardRules}
        emails={emails}
        writable={writable}
        notice={sp.paid ? noticeText(sp) : null}
        currency={offering.enrollment?.currency ?? "usd"}
      />
      <p className="mt-3 max-w-3xl text-xs text-zinc-500">
        To stop a link from counting, add the person&apos;s email under <code>disabled:</code> in config/referrals.yaml. Clicks from link
        previews and bots aren&apos;t counted; &ldquo;People&rdquo; is an estimate of different browsers.
      </p>
    </main>
  );
}

function noticeText(sp: { paid?: string; why?: string; n?: string; left?: string; failed?: string; nolock?: string }): string {
  if (sp.paid === "batch") {
    const n = Number(sp.n) || 0;
    const left = Number(sp.left) || 0;
    const failed = Number(sp.failed) || 0;
    const noLock = Number(sp.nolock) || 0;
    return `Paid ${n} as cashback.${left ? ` ${left} couldn't be paid that way: pay them by hand.` : ""}${noLock ? ` ${noLock} weren't sent: cashback needs Upstash Redis (connect it, or pay by hand).` : ""}${failed ? ` ${failed} failed: check the logs.` : ""}`;
  }
  const base = PAID_MESSAGES[sp.paid ?? ""] ?? "";
  const why = typeof sp.why === "string" && /^[a-zA-Z' ]{1,80}$/.test(sp.why) ? `: ${sp.why}.` : base.endsWith(".") ? "" : ".";
  return base ? base + why : "";
}

const STATUS_LABEL: Record<RewardRow["status"], string> = { holding: "In hold", due: "Due", paid: "Paid", void: "Refunded: none" };

/** The referrer rewards of this course and the owner's buttons to pay them. */
function RewardsSection(props: {
  offeringSlug: string;
  rewards: RewardRow[];
  rewardRules: RewardRules | null;
  emails: Map<string, string>;
  writable: boolean;
  notice: string | null;
  currency: string;
}) {
  const { offeringSlug, rewards, rewardRules, emails, writable, notice, currency } = props;
  const cur = (minor: number, c: string) => formatMoney(minor / 100, c);
  const referrerNow = rewardRules ? rateNow(rewardRules.referrer) : 0;
  const referredNow = rewardRules ? rateNow(rewardRules.referred) : 0;
  const due = rewards.filter((r) => r.status === "due");
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return (
    <section id="rewards" className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Rewards</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        {rewardRules && (referrerNow > 0 || referredNow > 0) ? (
          <>
            Now: the referrer gets {referrerNow > 0 ? `up to ${cur(referrerNow, currency)}` : "nothing"} per new paid student, due {rewardRules.holdDays}{" "}
            days after the course starts (after the payment for those who join later; without a start date it waits); the referred buyer gets {referredNow > 0 ? `${cur(referredNow, currency)} off` : "no discount"}.{" "}
            {rewardRules.cashbackDays > 0
              ? `Cashback goes onto the referrer's own payment from the last ${rewardRules.cashbackDays} days; otherwise pay by hand and mark it paid.`
              : "Cashback is off: pay by hand and mark it paid."}
          </>
        ) : (
          <>No rewards are set (rewards: in config/referrals.yaml).</>
        )}
      </p>
      {notice ? <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{notice}</p> : null}
      {rewards.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-600">No rewards yet.</p>
      ) : (
        <>
          {due.length > 0 && writable ? (
            <form action={payDueCashbacksAction} className="mt-3">
              <input type="hidden" name="offering" value={offeringSlug} />
              <button type="submit" className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
                Pay {due.length} due as cashback
              </button>
            </form>
          ) : null}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-zinc-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">Referrer</th>
                  <th className="py-1 pr-4 font-medium">Referred payment</th>
                  <th className="py-1 pr-4 font-medium">Reward</th>
                  <th className="py-1 pr-4 font-medium">Status</th>
                  <th className="py-1 font-medium" />
                </tr>
              </thead>
              <tbody>
                {rewards.map((r) => (
                  <tr key={r.referredSession} className="border-t border-zinc-200 align-top">
                    <td className="py-2 pr-4">{emails.get(r.referrer) ?? r.referrer}</td>
                    <td className="py-2 pr-4">{r.referredPaidAt.slice(0, 10)}</td>
                    <td className="py-2 pr-4">
                      {cur(r.amountMinor, r.currency)}
                      {r.offsetMinor > 0 ? (
                        <span className="block text-xs text-zinc-500">
                          {cur(r.earnedMinor, r.currency)} less {cur(r.offsetMinor, r.currency)} for a refunded referral
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4">
                      {STATUS_LABEL[r.status]}
                      {r.status === "holding" ? (
                        <span className="text-xs text-zinc-500">{r.dueAtMs === null ? " (waits for the course start date)" : ` until ${day(r.dueAtMs)}`}</span>
                      ) : null}
                      {r.payout ? (
                        <span className="text-xs text-zinc-500">
                          {" "}
                          ({{ cashback: "cashback", manual: "by hand", offset: "offset" }[r.payout.method]}, {r.payout.paidAt.slice(0, 10)})
                        </span>
                      ) : null}
                      {r.refundedAfterPayout ? <span className="block text-xs text-red-700">The referred purchase was refunded after this was paid; it is taken off this referrer&apos;s next rewards.</span> : null}
                    </td>
                    <td className="py-2">
                      {r.status === "due" && writable ? (
                        <div className="flex flex-wrap gap-2">
                          {(["cashback", "manual"] as const).map((how) => (
                            <form key={how} action={payReferralRewardAction}>
                              <input type="hidden" name="offering" value={offeringSlug} />
                              <input type="hidden" name="session" value={r.referredSession} />
                              <input type="hidden" name="how" value={how} />
                              <button type="submit" className="rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100">
                                {how === "cashback" ? "Pay as cashback" : "Mark paid by hand"}
                              </button>
                            </form>
                          ))}
                        </div>
                      ) : r.status === "void" && writable ? (
                        // A cashback sent just before the refund would be found and recorded.
                        <form action={payReferralRewardAction}>
                          <input type="hidden" name="offering" value={offeringSlug} />
                          <input type="hidden" name="session" value={r.referredSession} />
                          <input type="hidden" name="how" value="cashback" />
                          <button type="submit" className="rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100">
                            Check Stripe for a cashback
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 max-w-3xl text-xs text-zinc-500">
            A paid reward is a record in config/referral-payouts/ and shows here after the next deploy; paying again before then is safe (it&apos;s
            checked first). Cashback is a partial refund on the referrer&apos;s own payment and never refunds it in full.
          </p>
        </>
      )}
    </section>
  );
}
