"use server";

import { redirect } from "next/navigation";
import { adminBack } from "@/lib/admin-return";
import { canAdminGiveCredit, canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { newCreditId, type Credit } from "@/lib/credits";
import { isIsoCalendarDate } from "@/lib/dates";
import { enrollmentsWritable, writeCredit } from "@/lib/enrollment-writer";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Back = (slug: string, state: string) => never;
const backFor =
  (formData: FormData) =>
  (slug: string, state: string): never =>
    adminBack(formData, slug, { credit: state }, "credits");

/**
 * Owners: give a student a credit towards a later class instead of a refund (lib/credits.ts). It
 * belongs to that email and comes off their price once, automatically.
 */
export async function giveCreditAction(formData: FormData): Promise<void> {
  const back: Back = backFor(formData);
  const slug = String(formData.get("offering") ?? "");
  if (!isSafeSlug(slug) || !canAdminSeeEnrollments(await getCurrentUserEmail(), slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable");
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  if (!EMAIL_RE.test(email)) back(slug, "email");
  const kind = String(formData.get("kind") ?? "");
  const until = String(formData.get("until") ?? "").trim();
  if (until && !isIsoCalendarDate(until)) back(slug, "until");
  const forCourses = String(formData.get("for") ?? "all").trim();
  const listed = forCourses
    .split(/[\s,]+/)
    .filter(Boolean);
  if (forCourses !== "all" && (!listed.length || !listed.every(isSafeSlug))) back(slug, "courses");
  const offerings = forCourses === "all" ? ("all" as const) : [...new Set(listed)];
  // Only for courses this owner owns ("all": owners of every course, future ones too).
  if (!canAdminGiveCredit(await getCurrentUserEmail(), slug, offerings)) back(slug, offerings === "all" ? "scope-all" : "scope");
  let value: Pick<Credit, "amount" | "currency" | "percent">;
  if (kind === "full") value = { percent: 100 };
  else {
    const n = Number(String(formData.get("amount") ?? "").trim());
    if (!(n > 0) || n > 100_000 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) back(slug, "amount");
    let currency = "usd";
    try {
      currency = loadOffering(slug).enrollment?.currency ?? "usd";
    } catch {
      // the course's currency, or dollars
    }
    value = { amount: Math.round(n * 100), currency };
  }
  const credit: Credit = {
    id: newCreditId(),
    email,
    ...value,
    offerings,
    ...(until ? { until } : {}),
    fromOffering: slug,
    createdAt: new Date().toISOString(),
    source: "platform",
  };
  try {
    await writeCredit(customer, credit);
  } catch (e) {
    console.error(`[credits] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    back(slug, "error");
  }
  back(slug, "given");
}
