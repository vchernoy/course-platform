"use server";

import { redirect } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { sendAlert } from "@/lib/alerts";
import { getCurrentUserEmail } from "@/lib/authz";
import { PLATFORM_URL } from "@/lib/brand";
import { customerOfOffering } from "@/lib/content-roots";
import { loadEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { writeHouseholdEvent } from "@/lib/enrollment-writer";
import { householdProblem, householdSeats, normalize, type HouseholdEvent, type Relation } from "@/lib/household";
import { payerRecord } from "@/lib/household-payer";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { loadOffering } from "@/lib/offerings";
import { requestOrigin } from "@/lib/request-origin";
import { isSafeSlug } from "@/lib/slug";
import { emailHasOfferingAccess } from "@/lib/students";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";

function done(offering: string, result: string): never {
  redirect(`/admin/offerings/${offering}/enrollments?household=${encodeURIComponent(result)}#household`);
}

function back(offering: string, result: string): never {
  redirect(`/offerings/${offering}?household=${encodeURIComponent(result)}#household`);
}

/**
 * "Add a household member" (#96): only the payer of a paid, non-refunded enrollment may ask. Writes a
 * request event and alerts the owner; the owner approves on the enrollments page.
 */
export async function requestHouseholdMemberAction(formData: FormData): Promise<void> {
  const offering = String(formData.get("offering") ?? "");
  if (!isSafeSlug(offering)) return;
  const email = normalize(String(formData.get("email") ?? ""));
  const relation = String(formData.get("relation") ?? "");
  const payerEmail = await getCurrentUserEmail();
  const customer = customerOfOffering(offering);
  if (!payerEmail || !customer) back(offering, "error");
  const record = payerRecord(loadEnrollmentRecords(customer), offering, payerEmail);
  if (!record) back(offering, "error");
  if (formData.get("household") !== "yes") back(offering, "confirm");
  let seats: number;
  try {
    seats = householdSeats(loadOffering(offering));
  } catch {
    back(offering, "error");
  }
  const problem = householdProblem({
    payerEmail,
    email,
    relation,
    household: loadHouseholds(customer).get(record.stripeSession),
    seats,
    hasAccess: emailHasOfferingAccess(email, offering),
    countPending: true,
  });
  if (problem) back(offering, `problem:${problem}`);
  const event: HouseholdEvent = { stripeSession: record.stripeSession, offering, kind: "request", email, relation: relation as Relation, at: new Date().toISOString(), by: "payer" };
  try {
    await writeHouseholdEvent(customer, event);
  } catch (e) {
    console.error(`[household] ${offering}: request not recorded: ${e instanceof Error ? e.message : "error"}`);
    back(offering, "error");
  }
  // Alerts mask emails; the owner sees who on the enrollments page.
  await sendAlert({ title: "Household member requested", details: { Offering: offering, Payment: record.stripeSession, Relation: relation, Review: `${PLATFORM_URL}/admin/offerings/${offering}/enrollments` } });
  back(offering, "sent");
}

/**
 * Owners, on the enrollments page: approve or decline a request, remove a member, or add one directly
 * (no request). Approving writes the event, then welcomes the member and tags them in Kit.
 */
export async function decideHouseholdAction(formData: FormData): Promise<void> {
  const offering = String(formData.get("offering") ?? "");
  if (!isSafeSlug(offering)) return;
  const page = `/admin/offerings/${offering}/enrollments`;
  const admin = await getCurrentUserEmail();
  if (!admin || !canAdminSeeEnrollments(admin, offering)) redirect(page);
  const customer = customerOfOffering(offering);
  if (!customer) done(offering, "error");
  const kind = String(formData.get("kind") ?? "");
  const session = String(formData.get("session") ?? "");
  const email = normalize(String(formData.get("email") ?? ""));
  const record = loadEnrollmentRecords(customer).find((r) => r.stripeSession === session && r.offering === offering);
  if (!record) done(offering, "problem:That payment isn't active (refunded or not found).");
  const household = loadHouseholds(customer).get(session);
  const pending = household?.pending.find((p) => p.email === email);
  const member = household?.members.find((m) => m.email === email);

  let relation: Relation;
  let eventKind: HouseholdEvent["kind"];
  if (kind === "approve" || kind === "add") {
    relation = (kind === "approve" ? pending?.relation : String(formData.get("relation") ?? "")) as Relation;
    if (kind === "approve" && !pending) done(offering, "problem:That request isn't pending any more.");
    let seats: number;
    try {
      seats = householdSeats(loadOffering(offering));
    } catch {
      done(offering, "error");
    }
    const problem = householdProblem({ payerEmail: record.email, email, relation, household, seats, hasAccess: emailHasOfferingAccess(email, offering), countPending: false });
    if (problem) done(offering, `problem:${problem}`);
    eventKind = "approve";
  } else if (kind === "decline") {
    if (!pending) done(offering, "problem:That request isn't pending any more.");
    relation = pending.relation;
    eventKind = "decline";
  } else if (kind === "remove") {
    if (!member) done(offering, "problem:That person isn't a household member.");
    relation = member.relation;
    eventKind = "remove";
  } else {
    done(offering, "error");
  }
  try {
    await writeHouseholdEvent(customer, { stripeSession: session, offering, kind: eventKind, email, relation, at: new Date().toISOString(), by: normalize(admin) });
  } catch (e) {
    console.error(`[household] ${offering}: ${eventKind} not recorded: ${e instanceof Error ? e.message : "error"}`);
    done(offering, "error");
  }
  if (eventKind === "approve") {
    const siteOrigin = process.env.VERCEL_ENV === "production" ? PLATFORM_URL : await requestOrigin();
    await Promise.allSettled([
      kitSubscribe(customer, email, [kitTags.student(offering)]),
      (async () => {
        const o = loadOffering(offering);
        await sendWelcomeEmail(customer, {
          record: { email, offering, ...(record.until ? { until: record.until } : {}) },
          offeringTitle: o.title,
          siteOrigin,
          modules: o.modules.filter((m) => !m.draft),
          intro: loadWelcomeIntro(offering),
          householdOf: record.name ?? "",
        });
      })(),
    ]);
  }
  done(offering, eventKind);
}
