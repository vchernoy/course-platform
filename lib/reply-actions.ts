"use server";

import { redirect } from "next/navigation";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { canViewOffering, getCurrentPerson, getCurrentUserEmail } from "@/lib/authz";
import { canAdminActOnContact } from "@/lib/contact-access";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { canOwnerActOnContact } from "@/lib/my-messages";
import { loadOffering } from "@/lib/offerings";
import { cleanMessage, isQuestionId } from "@/lib/questions";
import { cleanTeamReply, isReplyId } from "@/lib/replies";
import { deliverContactReply, studentReplyOnQuestion, teamReplyOnContact, teamReplyOnQuestion, visitorReplyOnContact } from "@/lib/reply-core";
import { requestOrigin } from "@/lib/request-origin";
import { loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import { contactMessagesNow, contactRepliesNow, questionsNow } from "@/lib/threads";

/*
 * Replies (lib/replies.ts) from the site. Each action checks who is signed in and what they may
 * answer itself, then does what lib/reply-core.ts does (the same as a reply by email), and comes back
 * to its page with a state (admin: ?reply=<ReplyState>&to=<id>; Help page:
 * ?replied=<StudentReplyState>&q=<id>).
 */

/** sent: recorded and emailed; nomail: recorded, email not configured; unsent: recorded, the email failed. */
export type ReplyState = "sent" | "nomail" | "unsent" | "empty" | "long" | "missing" | "unavailable" | "error";
export type StudentReplyState = "ok" | "empty" | "long" | "links" | "limit" | "closed" | "missing" | "unavailable" | "error";

/** The course team answers a Help question; the student gets a short email with a link, not the reply. */
export async function replyToQuestionAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  const id = formData.get("id");
  if (!isSafeSlug(slug)) redirect("/admin");
  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  const inbox = `/admin/offerings/${slug}/questions`;
  if (!customer || !isQuestionId(id)) redirect(inbox);
  function done(state: ReplyState): never {
    redirect(`${inbox}?reply=${state}&to=${id}#q-${id}`);
  }
  const cleaned = cleanTeamReply(formData.get("message"));
  if ("error" in cleaned) done(cleaned.error);
  if (!enrollmentsWritable(customer)) done("unavailable");
  const q = (await questionsNow(customer, slug)).find((x) => x.id === id);
  if (!q) done("missing");
  let offeringTitle: string;
  try {
    offeringTitle = loadOffering(slug).title;
  } catch {
    done("missing");
  }
  done(await teamReplyOnQuestion({ customer, offering: { slug, title: offeringTitle }, question: q, by: email, message: cleaned.message, siteOrigin: await requestOrigin() }));
}

/**
 * The team answers a site contact message. The visitor may have no account, so the reply itself is
 * emailed to their address (reply-to the customer's support address).
 */
export async function replyToContactAction(formData: FormData): Promise<void> {
  const site = String(formData.get("site") ?? "");
  const offering = String(formData.get("offering") ?? "");
  const id = formData.get("id");
  if (!isSafeSlug(site) || (offering && !isSafeSlug(offering))) redirect("/admin");
  const email = await getCurrentUserEmail();
  const customer = customerOfSite(site);
  if (!email || !customer || !isQuestionId(id)) redirect("/admin");
  const message = (await contactMessagesNow(customer, { site })).find((m) => m.id === id);
  if (!canAdminActOnContact(email, site, offering || undefined, message)) redirect("/admin");
  const back = offering ? `/admin/offerings/${offering}/questions` : `/admin/sites/${site}/messages`;
  function done(state: ReplyState): never {
    redirect(`${back}?reply=${state}&to=${id}#c-${id}`);
  }
  if (!message) done("missing");
  const cleaned = cleanTeamReply(formData.get("message"));
  if ("error" in cleaned) done(cleaned.error);
  if (!enrollmentsWritable(customer)) done("unavailable");
  let title: string;
  try {
    title = message.offering ? loadOffering(message.offering).title : loadSite(site).title;
  } catch {
    done("missing");
  }
  done(await teamReplyOnContact({ customer, site, message, title, by: email, text: cleaned.message }));
}

/**
 * "Email it again": sends a team reply already recorded on a contact message to the visitor once
 * more, e.g. when its email couldn't be sent (Resend down, the day's email budget, a reply by email
 * whose delivery failed). Nothing is recorded; the same people who may answer may resend.
 */
export async function resendContactReplyAction(formData: FormData): Promise<void> {
  const site = String(formData.get("site") ?? "");
  const offering = String(formData.get("offering") ?? "");
  const id = formData.get("id");
  const replyId = formData.get("reply");
  if (!isSafeSlug(site) || (offering && !isSafeSlug(offering))) redirect("/admin");
  const email = await getCurrentUserEmail();
  const customer = customerOfSite(site);
  if (!email || !customer || !isQuestionId(id)) redirect("/admin");
  const message = (await contactMessagesNow(customer, { site })).find((m) => m.id === id);
  if (!canAdminActOnContact(email, site, offering || undefined, message)) redirect("/admin");
  const back = offering ? `/admin/offerings/${offering}/questions` : `/admin/sites/${site}/messages`;
  function done(state: ReplyState): never {
    redirect(`${back}?reply=${state}&to=${id}#c-${id}`);
  }
  if (!message || !isReplyId(replyId)) done("missing");
  const reply = (await contactRepliesNow(customer, [site])).get(`${site}/${id}`)?.find((r) => r.id === replyId && r.from === "team");
  if (!reply) done("missing");
  let title: string;
  try {
    title = message.offering ? loadOffering(message.offering).title : loadSite(site).title;
  } catch {
    done("missing");
  }
  done(await deliverContactReply(customer, site, message, reply, title));
}

/**
 * A student answers back on their own Help question (never someone else's, never a closed one).
 * Same rules as a question: plain text, no links, counted in the day's questions. Reopens it ("new")
 * and emails the team like a question.
 */
export async function studentReplyAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  if (!isSafeSlug(slug)) redirect("/");
  const { email, name } = await getCurrentPerson();
  if (!email || !(await canViewOffering(email, slug))) redirect(`/offerings/${slug}`);
  const id = formData.get("id");
  if (!isQuestionId(id)) redirect(`/offerings/${slug}/help`);
  function back(state: StudentReplyState): never {
    redirect(`/offerings/${slug}/help?replied=${state}&q=${id}#q-${id}`);
  }
  const cleaned = cleanMessage(formData.get("message"));
  if ("error" in cleaned) back(cleaned.error);
  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back("unavailable");
  const me = normalizeEmail(email);
  // Only the asker's own question, checked here on the server.
  const q = (await questionsNow(customer, slug)).find((x) => x.id === id && normalizeEmail(x.email) === me);
  if (!q) back("missing");
  if (q.status === "closed") back("closed");
  let offering;
  try {
    offering = loadOffering(slug);
  } catch {
    back("missing");
  }

  back(await studentReplyOnQuestion({ customer, offering: { slug, title: offering.title, help: offering.help }, question: q, email, ...(name ? { name } : {}), message: cleaned.message, siteOrigin: await requestOrigin() }));
}

/**
 * "Your messages" (#266): the signed-in owner of a contact message's address answers it on the site,
 * as they could by email (visitorReplyOnContact: the same limits, the conversation reopens, the team
 * gets the email). Only a conversation lib/my-messages.ts shows them: one of their verified
 * addresses, and sent signed in or already answered by the team.
 */
export async function ownerContactReplyAction(formData: FormData): Promise<void> {
  const site = String(formData.get("site") ?? "");
  const id = formData.get("id");
  const { emails, name } = await getCurrentPerson();
  if (!emails.length) redirect("/sign-in?redirect_url=/dashboard/messages");
  if (!isSafeSlug(site) || !isQuestionId(id)) redirect("/dashboard/messages");
  function back(state: StudentReplyState): never {
    redirect(`/dashboard/messages?replied=${state}&m=${site}.${id}#m-${site}-${id}`);
  }
  const cleaned = cleanMessage(formData.get("message"));
  if ("error" in cleaned) back(cleaned.error);
  const customer = customerOfSite(site);
  if (!customer || !enrollmentsWritable(customer)) back("unavailable");
  const thread = await canOwnerActOnContact(emails, site, id);
  if (!thread) back("missing");
  const m = thread.message;
  if (m.status === "closed") back("closed");
  let title: string;
  let help;
  try {
    const offering = m.offering ? loadOffering(m.offering) : undefined;
    help = offering?.help;
    title = offering ? offering.title : loadSite(site).title;
  } catch {
    back("missing");
  }
  back(
    await visitorReplyOnContact({
      customer,
      site,
      message: m,
      ...(m.offering ? { offering: { slug: m.offering, help } } : {}),
      title,
      text: cleaned.message,
      ...(name ? { name } : {}),
      siteOrigin: await requestOrigin(),
    })
  );
}
