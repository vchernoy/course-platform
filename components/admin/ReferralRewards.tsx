import { formatMoney } from "@/lib/offerings";
import { rateNow, type RewardRow } from "@/lib/referral-rewards";
import type { RewardRules } from "@/lib/referral-settings";
import { payDueCashbacksAction, payDueCreditsAction, payReferralRewardAction } from "@/lib/referral-reward-actions";
import { Person } from "@/components/admin/Person";
import type { PersonNames } from "@/lib/person-names";

/** What the ?paid= result of a payout (lib/referral-reward-actions.ts) says. */
const PAID_MESSAGES: Record<string, string> = {
  cashback: "Paid as cashback (a partial refund on the referrer's own payment).",
  credit: "Paid as a credit for a later class: it comes off the referrer's price at their next checkout (Enrollments → Credits for a later class).",
  manual: "Recorded as paid by hand.",
  offset: "Nothing to send: the whole reward went against an earlier refunded referral. Recorded.",
  already: "That reward was already paid; its record is in place.",
  pending: "Stripe is still processing that cashback; it is recorded once it succeeds. Try again in a few minutes.",
  "not-due": "That reward isn't due (still in the hold, refunded, disputed, or not found).",
  "no-cashback": "Couldn't pay it as cashback",
  "no-lock":
    "Cashback and credit payouts need Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN), so two payouts can't run at once and pay twice. Nothing was paid. Connect Redis, or pay by hand: check the reward first, then send the money, then mark it paid.",
  "same-household": "No reward: the referrer and the buyer are in one household. Nothing was paid.",
  "household-unchecked": "Clerk didn't answer, so it couldn't be checked whether the referrer and the buyer are in one household. Nothing was paid. Try again in a few minutes.",
  "manual-same-household": "Not recorded: the referrer and the buyer are in one household, so there is no reward. If you haven't sent the money, don't.",
  "manual-unchecked":
    "Not recorded: Clerk didn't answer, so it couldn't be checked whether the referrer and the buyer are in one household. If you haven't sent the money, wait and try again in a few minutes.",
  "manual-no-address":
    "Not recorded: no address is left to check whether the referrer and the buyer are in one household (e.g. the referrer's account was deleted). If you haven't sent the money, make sure first that they aren't.",
  "manual-amount-changed": "Not recorded: this reward isn't the amount you confirmed any more. Confirm it only if you sent exactly the amount shown now.",
  unavailable: "Paying rewards isn't available right now",
  error: "Something went wrong; nothing was recorded. Check the logs before trying again.",
};

export type PaidQuery = { paid?: string; why?: string; n?: string; left?: string; failed?: string; nolock?: string; household?: string; unchecked?: string; for?: string };

/** The reward a mark by hand wasn't recorded for (?for=), so the page can ask whether it was already sent; or null. */
export function rewardToConfirm(sp: PaidQuery): string | null {
  return typeof sp.paid === "string" && sp.paid.startsWith("manual-") && typeof sp.for === "string" ? sp.for : null;
}

export function rewardNoticeText(sp: PaidQuery): string {
  if (sp.paid === "batch" || sp.paid === "batch-credit") {
    const n = Number(sp.n) || 0;
    const left = Number(sp.left) || 0;
    const failed = Number(sp.failed) || 0;
    const noLock = Number(sp.nolock) || 0;
    const household = Number(sp.household) || 0;
    const unchecked = Number(sp.unchecked) || 0;
    const credit = sp.paid === "batch-credit";
    return `Paid ${n} as ${credit ? "credit for a later class" : "cashback"}.${left ? ` ${left} couldn't be paid that way: ${credit ? "pay them by hand" : "pay them as credit or by hand"}.` : ""}${noLock ? ` ${noLock} weren't sent: ${credit ? "credit" : "cashback"} needs Upstash Redis (connect it, or pay by hand).` : ""}${household ? ` ${household} not paid: the referrer and the buyer are in one household, so there is no reward.` : ""}${unchecked ? ` ${unchecked} not paid: Clerk didn't answer, so the household check couldn't run. Try again in a few minutes.` : ""}${failed ? ` ${failed} failed: check the logs.` : ""}`;
  }
  const base = PAID_MESSAGES[sp.paid ?? ""] ?? "";
  const why = typeof sp.why === "string" && /^[a-zA-Z' ]{1,80}$/.test(sp.why) ? `: ${sp.why}.` : base.endsWith(".") ? "" : ".";
  return base ? base + why : "";
}

const STATUS_LABEL: Record<RewardRow["status"], string> = { holding: "In hold", due: "Due", paid: "Paid", void: "Refunded: none" };
const METHOD_LABEL: Record<NonNullable<RewardRow["payout"]>["method"], string> = {
  cashback: "cashback",
  manual: "by hand",
  offset: "offset",
  credit: "credit for a later class",
};
const BUTTON_LABEL = { cashback: "Pay as cashback", credit: "Pay as credit for a later class", manual: "Mark paid by hand" } as const;

const primary = "rounded bg-zinc-900 px-2 py-1 text-xs font-medium text-white hover:bg-zinc-700";
const secondary = "rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100";

function PayButton(props: { offeringSlug: string; session: string; how: keyof typeof BUTTON_LABEL | "check"; main?: boolean }) {
  const how = props.how === "check" ? "cashback" : props.how;
  return (
    <form action={payReferralRewardAction}>
      <input type="hidden" name="offering" value={props.offeringSlug} />
      <input type="hidden" name="session" value={props.session} />
      <input type="hidden" name="how" value={how} />
      <button type="submit" className={props.main ? primary : secondary} data-pay={props.how}>
        {props.how === "check" ? "Check Stripe for a cashback" : BUTTON_LABEL[props.how]}
      </button>
    </form>
  );
}

/** By hand only: the owner says the money already went out, so it is recorded although the household check refused. */
function AlreadySentButton(props: { offeringSlug: string; session: string; sentMinor: number; currency: string }) {
  return (
    <form action={payReferralRewardAction}>
      <input type="hidden" name="offering" value={props.offeringSlug} />
      <input type="hidden" name="session" value={props.session} />
      <input type="hidden" name="how" value="manual" />
      <input type="hidden" name="sent" value={props.sentMinor} />
      <button type="submit" className={secondary} data-already-sent={props.session}>
        I already sent {formatMoney(props.sentMinor / 100, props.currency)}, record it
      </button>
    </form>
  );
}

/**
 * The referrer rewards of a course and the owner's buttons to pay them (Admin → the course →
 * Referrals → Rewards). `noCashback`: the rewards whose referrer has no recent platform payment to
 * take a cashback (lib/referral-rewards.ts cashbackCandidates), e.g. past students of another
 * platform: for them a credit for a later class comes first. `byHand`: what each reward would be
 * recorded as when paid by hand (rewardByHand; those with nothing to send left out). `toConfirm`: the
 * reward a mark by hand was just refused for (rewardToConfirm).
 */
export function ReferralRewardsSection(props: {
  offeringSlug: string;
  rewards: RewardRow[];
  rewardRules: RewardRules | null;
  emails: Map<string, string>;
  /** Names by normalized email (lib/person-names.ts). */
  names?: PersonNames;
  writable: boolean;
  notice: string | null;
  currency: string;
  noCashback: ReadonlySet<string>;
  byHand: ReadonlyMap<string, number>;
  toConfirm: string | null;
}) {
  const { offeringSlug, rewards, rewardRules, emails, names = new Map(), writable, notice, currency, noCashback, byHand, toConfirm } = props;
  const cur = (minor: number, c: string) => formatMoney(minor / 100, c);
  const referrerNow = rewardRules ? rateNow(rewardRules.referrer) : 0;
  const referredNow = rewardRules ? rateNow(rewardRules.referred) : 0;
  const due = rewards.filter((r) => r.status === "due");
  const confirmRow = writable ? rewards.find((r) => r.referredSession === toConfirm && byHand.has(r.referredSession)) : undefined;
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
              ? `Cashback goes onto the referrer's own payment from the last ${rewardRules.cashbackDays} days; otherwise pay it as a credit for a later class, or by hand.`
              : "Cashback is off: pay it as a credit for a later class, or by hand."}
          </>
        ) : (
          <>No rewards are set (rewards: in config/referrals.yaml).</>
        )}
      </p>
      {notice ? <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{notice}</p> : null}
      {confirmRow ? (
        <div className="mt-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-zinc-800" data-confirm-sent>
          <p className="mb-2">
            Did you already send this reward by hand ({emails.get(confirmRow.referrer) ?? confirmRow.referrer}, for the payment of {confirmRow.referredPaidAt.slice(0, 10)})? Then
            record it: a reward already paid stays paid. The record says what the household check found.
          </p>
          <AlreadySentButton offeringSlug={offeringSlug} session={confirmRow.referredSession} sentMinor={byHand.get(confirmRow.referredSession)!} currency={confirmRow.currency} />
        </div>
      ) : null}
      {rewards.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-600">No rewards yet.</p>
      ) : (
        <>
          {due.length > 0 && writable ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <form action={payDueCashbacksAction}>
                <input type="hidden" name="offering" value={offeringSlug} />
                <button type="submit" className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
                  Pay {due.length} due as cashback
                </button>
              </form>
              <form action={payDueCreditsAction}>
                <input type="hidden" name="offering" value={offeringSlug} />
                <button type="submit" className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100">
                  Pay {due.length} due as credit
                </button>
              </form>
            </div>
          ) : null}
          {due.length > 0 && writable ? (
            <p className="mt-2 max-w-3xl text-sm text-zinc-600" data-by-hand-steps>
              Paying by hand: first check here that the reward is still due and that the two people aren&apos;t in one household, then send the
              money, then mark it paid. Marking checks again; if it can&apos;t record a reward you already sent, it says why and lets you confirm it.
            </p>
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
                {rewards.map((r) => {
                  const creditFirst = noCashback.has(r.referredSession);
                  return (
                    <tr key={r.referredSession} className="border-t border-zinc-200 align-top" data-reward={r.referredSession}>
                      <td className="py-2 pr-4">{emails.get(r.referrer) ? <Person email={emails.get(r.referrer)!} names={names} /> : r.referrer}</td>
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
                        {r.status === "void" && r.sameHousehold ? "No reward: same household" : STATUS_LABEL[r.status]}
                        {r.status === "holding" ? (
                          <span className="text-xs text-zinc-500">{r.disputed ? " (the referred payment is disputed)" : r.dueAtMs === null ? " (waits for the course start date)" : ` until ${day(r.dueAtMs)}`}</span>
                        ) : null}
                        {r.payout ? (
                          <span className="text-xs text-zinc-500">
                            {" "}
                            ({METHOD_LABEL[r.payout.method]}, {r.payout.paidAt.slice(0, 10)})
                          </span>
                        ) : null}
                        {r.refundedAfterPayout ? <span className="block text-xs text-red-700">The referred purchase was refunded after this was paid; it is taken off this referrer&apos;s next rewards.</span> : null}
                        {r.status === "paid" && (r.sameHousehold || r.payout?.household === "same") ? (
                          <span className="block text-xs text-amber-800" data-paid-household>
                            The referrer and this buyer are in one household.{r.refundedAfterPayout ? "" : " This reward is already paid, so it stays paid; nothing is taken back."}
                          </span>
                        ) : r.payout?.household === "unchecked" ? (
                          <span className="block text-xs text-amber-800" data-household-unchecked>
                            Recorded without the household check: it couldn&apos;t be made then.
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2">
                        {r.status === "due" && writable ? (
                          <>
                            <div className="flex flex-wrap gap-2">
                              {(creditFirst ? (["credit", "manual", "cashback"] as const) : (["cashback", "credit", "manual"] as const)).map((how, i) => (
                                <PayButton key={how} offeringSlug={offeringSlug} session={r.referredSession} how={how} main={creditFirst && i === 0} />
                              ))}
                            </div>
                            {creditFirst ? (
                              <p className="mt-1 text-xs text-zinc-500" data-no-cashback>
                                No recent platform payment of theirs to take a cashback: a credit for a later class is the usual way.
                              </p>
                            ) : null}
                          </>
                        ) : r.status === "void" && writable ? (
                          // A cashback sent just before the refund (or the household approval) would be found and recorded.
                          <>
                            <PayButton offeringSlug={offeringSlug} session={r.referredSession} how="check" />
                            {byHand.has(r.referredSession) ? (
                              // Sent by hand before the household was known here: it can still be recorded.
                              <details className="mt-1 text-xs text-zinc-500">
                                <summary className="cursor-pointer">Already sent by hand?</summary>
                                <p className="my-1">Only if you sent the money before you knew they are in one household.</p>
                                <AlreadySentButton offeringSlug={offeringSlug} session={r.referredSession} sentMinor={byHand.get(r.referredSession)!} currency={r.currency} />
                              </details>
                            ) : null}
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 max-w-3xl text-xs text-zinc-500">
            A paid reward is a record in config/referral-payouts/ and shows here after the next deploy; paying again before then is safe (it&apos;s
            checked first). Cashback is a partial refund on the referrer&apos;s own payment and never refunds it in full. A credit for a later
            class goes to the referrer&apos;s email, for this site&apos;s courses (the ones you own, unless you own them all), and comes off their
            price at their next checkout.
          </p>
        </>
      )}
    </section>
  );
}
