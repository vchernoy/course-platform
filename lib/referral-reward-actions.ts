"use server";

import { redirect } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { loadReferralRewards, markRewardPaidManually, payRewardAsCashback, payRewardAsCredit, type PayResult } from "@/lib/referral-payouts";
import { isSafeSlug } from "@/lib/slug";

/** ?paid= states shown on the admin referrals page. */
export type PaidState =
  | "cashback"
  | "manual"
  | "offset"
  | "credit"
  | "already"
  | "pending"
  | "not-due"
  | "no-cashback"
  | "no-lock"
  | "same-household"
  | "household-unchecked"
  | "unavailable"
  | "error"
  | "batch"
  | "batch-credit";

type How = "cashback" | "manual" | "credit";
const HOWS: readonly string[] = ["cashback", "manual", "credit"] satisfies How[];

const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

function back(slug: string, state: PaidState, extra: Record<string, string> = {}): never {
  redirect(`/admin/offerings/${slug}/referrals?${new URLSearchParams({ paid: state, ...extra }).toString()}#rewards`);
}

function stateOf(r: PayResult): PaidState {
  if (r.result === "paid") return r.method;
  if (r.result === "already-paid") return "already";
  return r.result;
}

/** Owners only (they see payments): the offering's customer, checked on the server. */
async function ownerCustomer(slug: string): Promise<string> {
  if (!isSafeSlug(slug)) redirect("/admin");
  if (!canAdminSeeEnrollments(await getCurrentUserEmail(), slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable");
  return customer;
}

/** One reward of this course: as cashback, as a credit for a later class, or recorded as paid by hand. */
export async function payReferralRewardAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  const admin = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(admin, slug)) redirect("/admin");
  const customer = await ownerCustomer(slug);
  const session = String(formData.get("session") ?? "");
  const how = String(formData.get("how") ?? "");
  if (!SESSION_RE.test(session) || !HOWS.includes(how)) back(slug, "error");
  // The reward must be one of this course's: an owner of one course can't pay another's.
  const row = loadReferralRewards(customer).find((r) => r.referredSession === session);
  if (!row || row.offering !== slug) back(slug, "not-due");
  let result: PayResult;
  try {
    result =
      how === "cashback"
        ? await payRewardAsCashback(customer, session, admin)
        : how === "credit"
          ? await payRewardAsCredit(customer, session, admin)
          : await markRewardPaidManually(customer, session);
  } catch (e) {
    console.error(`[referral-rewards] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    back(slug, "error");
  }
  back(slug, stateOf(result), result.result === "no-cashback" || result.result === "unavailable" ? { why: result.reason } : {});
}

/**
 * Every due reward of this course paid one way; those that can't be paid that way stay due. Without
 * the shared lock (Upstash Redis) nothing new goes out, but what is already done is still recorded.
 */
async function payAllDue(slug: string, admin: string | undefined, pay: typeof payRewardAsCashback, state: "batch" | "batch-credit"): Promise<void> {
  const customer = await ownerCustomer(slug);
  // Rewards that ended because both people are in one household go through too: nothing is sent for
  // them, but a payout already sent (its record missing) is found and recorded.
  const due = loadReferralRewards(customer).filter((r) => r.offering === slug && (r.status === "due" || (r.status === "void" && r.sameHousehold)));
  let noLock = 0;
  let paid = 0;
  let left = 0;
  let failed = 0;
  let household = 0;
  let unchecked = 0;
  for (const r of due) {
    try {
      const res = await pay(customer, r.referredSession, admin);
      if (res.result === "no-lock") noLock++;
      else if (res.result === "paid") paid++;
      else if (res.result === "household-unchecked") unchecked++;
      else if (res.result === "same-household") household += r.status === "due" ? 1 : 0; // the others already say so in the list
      else if (res.result !== "already-paid") left++;
    } catch (e) {
      failed++;
      console.error(`[referral-rewards] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (noLock && !paid && !left && !failed && !household && !unchecked) back(slug, "no-lock");
  back(slug, state, {
    n: String(paid),
    left: String(left),
    failed: String(failed),
    ...(noLock ? { nolock: String(noLock) } : {}),
    ...(household ? { household: String(household) } : {}),
    ...(unchecked ? { unchecked: String(unchecked) } : {}),
  });
}

/** Every due reward of this course as cashback; those that can't be paid that way stay due. */
export async function payDueCashbacksAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  const admin = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(admin, slug)) redirect("/admin");
  return payAllDue(slug, admin, payRewardAsCashback, "batch");
}

/** Every due reward of this course as a credit for a later class (e.g. those left after cashback). */
export async function payDueCreditsAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  const admin = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(admin, slug)) redirect("/admin");
  return payAllDue(slug, admin, payRewardAsCredit, "batch-credit");
}
