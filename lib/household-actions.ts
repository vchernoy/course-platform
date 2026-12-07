"use server";

import { redirect } from "next/navigation";
import { adminBack } from "@/lib/admin-return";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { sendAlert } from "@/lib/alerts";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { PLATFORM_URL } from "@/lib/brand";
import { customerOfOffering } from "@/lib/content-roots";
import { loadEnrollmentRecords } from "@/lib/enrollment-records";
import { readHouseholdEvents, writeHouseholdEvent } from "@/lib/enrollment-writer";
import { foldHousehold, householdHostKey, householdProblem, householdSeats, isEmail, isHostKey, normalize, type HouseholdEvent, type Relation } from "@/lib/household";
import { payerRecord } from "@/lib/household-payer";
import { loadOffering } from "@/lib/offerings";
import { requestOrigin } from "@/lib/request-origin";
import { isSafeSlug } from "@/lib/slug";
import { emailHasOfferingAccess, loadStudentsForCustomer, studentAccessUntil, studentAllowsOffering } from "@/lib/students";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";
import { recordZoomClosure } from "@/lib/zoom-join";

type Back = (offering: string, result: string) => never;
const doneFor =
  (formData: FormData) =>
  (offering: string, result: string): never =>
    adminBack(formData, offering, { household: result }, "household");

const BUSY = "problem:This household changed just now. Please reload the page and try again.";

/**
 * The household of one payment as stored right now (not as of the last deploy), so seat limits hold
 * between deploys; plus the number the next change takes.
 */
async function liveHousehold(customer: string, session: string) {
  const { events, nextSeq } = await readHouseholdEvents(customer, session);
  return { household: foldHousehold(events).get(session), nextSeq };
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
  // The payer must still have access to the class: an expired or refunded payment adds nobody.
  if (!(await canViewOffering(payerEmail, offering))) back(offering, "error");
  const record = payerRecord(loadEnrollmentRecords(customer), offering, payerEmail);
  if (!record) back(offering, "error");
  if (formData.get("household") !== "yes") back(offering, "confirm");
  let seats: number;
  try {
    seats = householdSeats(loadOffering(offering));
  } catch {
    back(offering, "error");
  }
  let live: Awaited<ReturnType<typeof liveHousehold>>;
  try {
    live = await liveHousehold(customer, record.stripeSession);
  } catch (e) {
    console.error(`[household] ${offering}: could not read the household: ${e instanceof Error ? e.message : "error"}`);
    back(offering, "error");
  }
  const problem = householdProblem({
    payerEmail,
    email,
    relation,
    household: live.household,
    seats,
    hasAccess: emailHasOfferingAccess(email, offering),
    countPending: true,
  });
  if (problem) back(offering, `problem:${problem}`);
  const event: HouseholdEvent = { stripeSession: record.stripeSession, offering, kind: "request", email, relation: relation as Relation, at: new Date().toISOString(), by: "payer" };
  let written: "created" | "exists";
  try {
    written = await writeHouseholdEvent(customer, event, live.nextSeq);
  } catch (e) {
    console.error(`[household] ${offering}: request not recorded: ${e instanceof Error ? e.message : "error"}`);
    back(offering, "error");
  }
  if (written === "exists") back(offering, BUSY);
  // Alerts mask emails; the owner sees who on the enrollments page.
  await sendAlert({ title: "Household member requested", details: { Offering: offering, Payment: record.stripeSession, Relation: relation, Review: `${PLATFORM_URL}/admin/offerings/${offering}/enrollments` } });
  back(offering, "sent");
}

/**
 * Owners, on the enrollments page: approve or decline a request, remove a member, or add one directly
 * (no request). Approving writes the event, then sends the member a welcome email (not added to Kit: no consent).
 * `kind=add-host` adds a member to any student by the host's email: to their payment's household if
 * they paid, otherwise to a household of their own (lib/household.ts `host`), which needs the host
 * to have access themselves (not as someone's household member).
 */
export async function decideHouseholdAction(formData: FormData): Promise<void> {
  const done: Back = doneFor(formData);
  const offering = String(formData.get("offering") ?? "");
  if (!isSafeSlug(offering)) return;
  const page = `/admin/offerings/${offering}/enrollments`;
  const admin = await getCurrentUserEmail();
  if (!admin || !canAdminSeeEnrollments(admin, offering)) redirect(page);
  const customer = customerOfOffering(offering);
  if (!customer) done(offering, "error");
  let kind = String(formData.get("kind") ?? "");
  let session = String(formData.get("session") ?? "");
  const email = normalize(String(formData.get("email") ?? ""));
  const records = loadEnrollmentRecords(customer);

  // Who the household belongs to: a payment, or a host who didn't pay through the site.
  let hostEmail: string;
  let hostUntil: string | undefined;
  let hostName: string | undefined;
  let hostKey = false;
  if (kind === "add-host") {
    const host = normalize(String(formData.get("host") ?? ""));
    if (!isEmail(host)) done(offering, "problem:Enter the student's email.");
    const paid = payerRecord(records, offering, host);
    if (paid) {
      session = paid.stripeSession;
    } else {
      const own = loadStudentsForCustomer(customer, { household: false });
      if (!studentAllowsOffering(own, host, offering)) {
        done(offering, `problem:${emailHasOfferingAccess(host, offering) ? "That student is someone's household member; add people to the main student instead." : "That student has no access to this course (changes from the last 15 minutes may not show yet)."}`);
      }
      session = householdHostKey(offering, host);
    }
    kind = "add";
  }
  let live: Awaited<ReturnType<typeof liveHousehold>>;
  try {
    live = await liveHousehold(customer, session);
  } catch (e) {
    console.error(`[household] ${offering}: could not read the household: ${e instanceof Error ? e.message : "error"}`);
    done(offering, "error");
  }
  if (isHostKey(session)) {
    hostKey = true;
    // The host's email: from the stored household, or from the form for its first member.
    hostEmail = live.household?.host ?? normalize(String(formData.get("host") ?? ""));
    if (!isEmail(hostEmail) || householdHostKey(offering, hostEmail) !== session) done(offering, "problem:That household wasn't found.");
    const own = loadStudentsForCustomer(customer, { household: false });
    if (kind === "add" && !studentAllowsOffering(own, hostEmail, offering)) done(offering, "problem:That student has no access to this course now.");
    hostUntil = studentAccessUntil(own, hostEmail, offering) ?? undefined;
  } else {
    const record = records.find((r) => r.stripeSession === session && r.offering === offering);
    if (!record) done(offering, "problem:That payment isn't active (refunded or not found).");
    hostEmail = record.email;
    hostUntil = record.until;
    hostName = record.name ?? "";
  }
  const household = live.household;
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
    const problem = householdProblem({ payerEmail: hostEmail, email, relation, household, seats, hasAccess: emailHasOfferingAccess(email, offering), countPending: false });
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
  let written: "created" | "exists";
  try {
    written = await writeHouseholdEvent(
      customer,
      { stripeSession: session, offering, kind: eventKind, email, relation, at: new Date().toISOString(), by: normalize(admin), ...(hostKey ? { host: hostEmail } : {}) },
      live.nextSeq
    );
  } catch (e) {
    console.error(`[household] ${offering}: ${eventKind} not recorded: ${e instanceof Error ? e.message : "error"}`);
    done(offering, "error");
  }
  if (written === "exists") done(offering, BUSY);
  if (eventKind === "approve") {
    // Access an owner closed earlier is back through this household place: lift the hold on a new
    // personal Zoom registration (lib/access-actions.ts). Best effort.
    await recordZoomClosure(email, offering, false).catch((e) =>
      console.error(`[household] ${offering}: zoom state: ${e instanceof Error ? e.message : "error"}`)
    );
    const siteOrigin = process.env.VERCEL_ENV === "production" ? PLATFORM_URL : await requestOrigin();
    // Only the welcome email: the member never agreed to the mailing list (the payer gave their
    // address), so they are not added to Kit. They can sign up themselves with "Notify me".
    try {
      const o = loadOffering(offering);
      await sendWelcomeEmail(customer, {
        record: { email, offering, ...(hostUntil ? { until: hostUntil } : {}) },
        offeringTitle: o.title,
        siteOrigin,
        modules: o.modules.filter((m) => !m.draft),
        intro: loadWelcomeIntro(offering),
        householdOf: hostName ?? "",
        ...(hostKey ? { opensSoon: true } : {}),
      });
    } catch (e) {
      console.error(`[household] ${offering}: welcome email not sent: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  done(offering, eventKind);
}
