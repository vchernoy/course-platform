"use server";

import { redirect } from "next/navigation";
import { adminBack } from "@/lib/admin-return";
import { canAdminGiveCredit, canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { discountCodeRule, newDiscountCodeId, type AdminDiscountCode } from "@/lib/discount-codes";
import { normalizeCode } from "@/lib/discounts";
import { loadDiscountsForCustomer } from "@/lib/discounts-load";
import { isIsoCalendarDate } from "@/lib/dates";
import { enrollmentsWritable, writeDiscountCode, writeDiscountCodeStop } from "@/lib/enrollment-writer";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{3,63}$/;
/**
 * The shortest new code that anyone may use; one bound to emails may be shorter. Only checked here,
 * when a code is made: codes that exist already, here or in discounts.yaml, keep working.
 */
const OPEN_CODE_MIN = 8;

type Back = (slug: string, state: string) => never;
const backFor =
  (formData: FormData) =>
  (slug: string, state: string): never =>
    adminBack(formData, slug, { discount: state }, "discounts");

function wholeNumber(raw: FormDataEntryValue | null): number | undefined | null {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : null;
}

/**
 * Owners: make a discount or promo code (lib/discount-codes.ts). It works like a rule of
 * discounts.yaml and takes effect with the next deploy, like credits.
 */
export async function createDiscountCodeAction(formData: FormData): Promise<void> {
  const back: Back = backFor(formData);
  const slug = String(formData.get("offering") ?? "");
  const by = await getCurrentUserEmail();
  if (!isSafeSlug(slug) || !by || !canAdminSeeEnrollments(by, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable");

  const code = normalizeCode(String(formData.get("code") ?? ""));
  if (code && !CODE_RE.test(code)) back(slug, "code");
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);

  const kind = String(formData.get("kind") ?? "");
  const n = Number(String(formData.get("value") ?? "").trim());
  let value: Pick<AdminDiscountCode, "percent" | "amount">;
  if (kind === "percent") {
    if (!(n > 0) || n > 100) back(slug, "percent");
    value = { percent: n };
  } else if (kind === "amount") {
    if (!(n > 0) || n > 100_000 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) back(slug, "amount");
    value = { amount: n };
  } else {
    back(slug, "error");
  }

  let emails: string[] | undefined;
  if (String(formData.get("who") ?? "") === "emails") {
    emails = [...new Set(String(formData.get("emails") ?? "").split(/[\s,;]+/).filter(Boolean).map(normalizeEmail))];
    if (!emails.length || emails.length > 50 || !emails.every((e) => EMAIL_RE.test(e))) back(slug, "emails");
  }
  if (code && !emails && code.length < OPEN_CODE_MIN) back(slug, "code-short");
  // Automatic for everyone would lower the price for every buyer: that needs a code or a list of emails.
  if (!code && !emails) back(slug, "needs-code");

  const offerings = String(formData.get("for") ?? "") === "all" ? ("all" as const) : [slug];
  if (!canAdminGiveCredit(by, slug, offerings)) back(slug, "scope-all");

  const from = String(formData.get("from") ?? "").trim();
  const until = String(formData.get("until") ?? "").trim();
  if ((from && !isIsoCalendarDate(from)) || (until && !isIsoCalendarDate(until)) || (from && until && until < from)) back(slug, "dates");
  const maxUses = wholeNumber(formData.get("maxUses"));
  const maxUsesPerUser = wholeNumber(formData.get("maxUsesPerUser"));
  if (maxUses === null || maxUsesPerUser === null) back(slug, "uses");

  const entry: AdminDiscountCode = {
    id: newDiscountCodeId(),
    ...(label ? { label } : {}),
    ...(code ? { code } : {}),
    ...value,
    ...(emails ? { emails } : {}),
    offerings,
    ...(from ? { from } : {}),
    ...(until ? { until } : {}),
    ...(maxUses !== undefined ? { maxUses } : {}),
    ...(maxUsesPerUser !== undefined ? { maxUsesPerUser } : {}),
    fromOffering: slug,
    createdAt: new Date().toISOString(),
    by: normalizeEmail(by),
    source: "platform",
  };
  try {
    discountCodeRule(entry);
  } catch {
    back(slug, "error");
  }
  // A code already in use (as deployed now; one made in the last ~15 minutes is checked on load).
  if (code) {
    let taken = false;
    try {
      taken = loadDiscountsForCustomer(customer).config.discounts.some((d) => d.code === code);
    } catch (e) {
      console.error(`[discount-codes] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (taken) back(slug, "taken");
  }
  try {
    await writeDiscountCode(customer, entry);
  } catch (e) {
    console.error(`[discount-codes] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    back(slug, "error");
  }
  back(slug, "created");
}

/** Owners: stop a discount made in the admin, from now on. Purchases already made keep it. */
export async function stopDiscountCodeAction(formData: FormData): Promise<void> {
  const back: Back = backFor(formData);
  const slug = String(formData.get("offering") ?? "");
  const by = await getCurrentUserEmail();
  if (!isSafeSlug(slug) || !by || !canAdminSeeEnrollments(by, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable");
  const id = String(formData.get("id") ?? "");
  let target;
  try {
    target = loadDiscountsForCustomer(customer).adminCodes.find((c) => c.id === id);
  } catch (e) {
    console.error(`[discount-codes] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Only a discount for this course, by an owner who could have made it.
  if (!target || (target.offerings !== "all" && !target.offerings.includes(slug)) || !canAdminGiveCredit(by, slug, target.offerings)) back(slug, "error");
  try {
    await writeDiscountCodeStop(customer, { id: target.id, at: new Date().toISOString(), by: normalizeEmail(by), source: "platform" });
  } catch (e) {
    console.error(`[discount-codes] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    back(slug, "error");
  }
  back(slug, "stopped");
}
