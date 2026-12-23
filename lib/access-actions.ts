"use server";

import { redirect } from "next/navigation";
import { adminBack } from "@/lib/admin-return";
import { welcomeAccessGrant } from "@/lib/access-welcome";
import { PLATFORM_URL } from "@/lib/brand";
import { requestOrigin } from "@/lib/request-origin";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadHouseholds } from "@/lib/enrollment-records";
import { newAccessChangeId, type AccessChange } from "@/lib/access-changes";
import { isIsoCalendarDate } from "@/lib/dates";
import { enrollmentsWritable, writeAccessChange } from "@/lib/enrollment-writer";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { cancelZoomForRefund, recordZoomClosure } from "@/lib/zoom-join";
import { accessMoveRefusal, householdAccessFlips, loadStudentsForCustomer, normalizeEmail, studentsAfterAccessChanges, studentAccessUntil, studentAllowsOffering, studentRecordingGrants } from "@/lib/students";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Back = (slug: string, state: string, welcome?: string) => never;
const backFor =
  (formData: FormData) =>
  (slug: string, state: string, welcome?: string): never =>
    adminBack(formData, slug, { access: state, welcome }, "access");

/**
 * Owners: change one student's access to this offering (lib/access-changes.ts). Give access (add or
 * extend, with an optional last day), close it, or move it to another email (their own payment and
 * history stay under the old email). Takes effect with the next deploy, like credits.
 */
export async function changeAccessAction(formData: FormData): Promise<void> {
  const back: Back = backFor(formData);
  const slug = String(formData.get("offering") ?? "");
  const by = await getCurrentUserEmail();
  if (!isSafeSlug(slug) || !by || !canAdminSeeEnrollments(by, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable");
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  if (!EMAIL_RE.test(email)) back(slug, "email");
  const kind = String(formData.get("change") ?? "");
  const until = String(formData.get("until") ?? "").trim();
  if (until && !isIsoCalendarDate(until)) back(slug, "until");

  // Access as deployed now (changes from the last ~15 minutes may not be in yet).
  const students = loadStudentsForCustomer(customer);
  const has = studentAllowsOffering(students, email, slug, "0000-00-00");
  // Every grant that opens their recordings now, so an extension or a move never shortens that window.
  const recordings = studentRecordingGrants(students, email, slug).slice(0, 20);
  const at = new Date().toISOString();
  const base = { offering: slug, at, by: normalizeEmail(by), source: "platform" as const };
  const changes: AccessChange[] = [];
  if (kind === "grant") {
    changes.push({ ...base, id: newAccessChangeId(), email, action: "grant", ...(until ? { until } : {}), ...(recordings.length ? { recordings } : {}), reason: has ? "extended" : "added" });
  } else if (kind === "end") {
    if (!has) back(slug, "no-access");
    changes.push({ ...base, id: newAccessChangeId(), email, action: "end", reason: "closed" });
  } else if (kind === "move") {
    const to = normalizeEmail(String(formData.get("to") ?? ""));
    if (!EMAIL_RE.test(to)) back(slug, "to");
    const refusal = accessMoveRefusal(students, email, to, slug);
    if (refusal) back(slug, refusal);
    const keep = studentAccessUntil(students, email, slug);
    // The new email first: if the second write fails, both have access rather than neither.
    changes.push({ ...base, id: newAccessChangeId(), email: to, action: "grant", ...(keep ? { until: keep } : {}), ...(recordings.length ? { recordings } : {}), reason: "moved-to" });
    changes.push({ ...base, id: newAccessChangeId(), email, action: "end", reason: "moved-from" });
  } else {
    back(slug, "error");
  }
  try {
    for (const c of changes) await writeAccessChange(customer, c);
  } catch (e) {
    console.error(`[access] ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    back(slug, "error");
  }
  // Personal Zoom links (#68): a closed email's link stops working, as after a refund, and the
  // closure is marked on their account first so a lesson opened before the deploy doesn't register
  // them again; access given back clears the mark. Best effort: the access change itself is saved.
  for (const c of changes) {
    try {
      await recordZoomClosure(c.email, slug, c.action === "end");
    } catch (e) {
      console.error(`[access] ${slug}: zoom state: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (c.action !== "end") continue;
    try {
      await cancelZoomForRefund(customer, slug, loadOffering(slug), c.email);
    } catch (e) {
      console.error(`[access] ${slug}: zoom: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Household members follow the payer or host (#96): a close or move-away that ends their place
  // stops their personal Zoom link too, and access given back lifts the hold. Best effort.
  try {
    const flips = householdAccessFlips(
      students,
      studentsAfterAccessChanges(customer, changes),
      loadHouseholds(customer),
      slug,
      changes.map((c) => c.email)
    );
    for (const email of flips.ended) {
      await recordZoomClosure(email, slug, true).catch((e) => console.error(`[access] ${slug}: household zoom state: ${e instanceof Error ? e.message : String(e)}`));
      await cancelZoomForRefund(customer, slug, loadOffering(slug), email).catch((e) => console.error(`[access] ${slug}: household zoom: ${e instanceof Error ? e.message : String(e)}`));
    }
    for (const email of flips.reopened) {
      await recordZoomClosure(email, slug, false).catch((e) => console.error(`[access] ${slug}: household zoom state: ${e instanceof Error ? e.message : String(e)}`));
    }
  } catch (e) {
    console.error(`[access] ${slug}: household zoom: ${e instanceof Error ? e.message : String(e)}`);
  }
  // "Send the welcome email" (ticked by default): to whoever now has access, after a grant or a move.
  let welcome: string | undefined;
  const to = changes.find((c) => c.action === "grant");
  if (formData.get("welcome") === "on" && to) {
    const siteOrigin = process.env.VERCEL_ENV === "production" ? PLATFORM_URL : await requestOrigin();
    welcome = await welcomeAccessGrant({ customer, email: to.email, offering: slug, ...(to.until ? { until: to.until } : {}), siteOrigin });
  }
  back(slug, `done-${kind}`, welcome);
}

/**
 * Owners: send the welcome email again to someone who has access to this offering now (lost it,
 * or never got one). Nothing else changes.
 */
export async function resendWelcomeAction(formData: FormData): Promise<void> {
  const back: Back = backFor(formData);
  const slug = String(formData.get("offering") ?? "");
  const by = await getCurrentUserEmail();
  if (!isSafeSlug(slug) || !by || !canAdminSeeEnrollments(by, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer) back(slug, "error");
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  if (!EMAIL_RE.test(email)) back(slug, "email");
  const students = loadStudentsForCustomer(customer);
  if (!studentAllowsOffering(students, email, slug)) back(slug, "no-access");
  const until = studentAccessUntil(students, email, slug);
  const siteOrigin = process.env.VERCEL_ENV === "production" ? PLATFORM_URL : await requestOrigin();
  const result = await welcomeAccessGrant({ customer, email, offering: slug, ...(until ? { until } : {}), siteOrigin, opensSoon: false });
  back(slug, `welcome-${result}`);
}
