"use server";

import { redirect } from "next/navigation";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { loadAdminsForCustomer } from "@/lib/admins";
import { sendAlert } from "@/lib/alerts";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { canAdminActOnContact } from "@/lib/contact-access";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { countFilesWithPrefix, enrollmentsWritable, writeContactStatus, writeQuestionStatus, writeReply } from "@/lib/enrollment-writer";
import { pushLive } from "@/lib/live-store";
import { loadOffering } from "@/lib/offerings";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { questionThrottleState, releaseQuestionThrottle } from "@/lib/question-throttle";
import { cleanMessage, DAILY_LIMIT, helpRecipients, isQuestionId } from "@/lib/questions";
import { cleanTeamReply, composeContactReplyEmail, composeReplyNotification, composeStudentReplyEmail, replyThreadDir, type Reply, type ReplyKind } from "@/lib/replies";
import { requestOrigin } from "@/lib/request-origin";
import { loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import { contactMessagesNow, questionsNow } from "@/lib/threads";
import { welcomeSender } from "@/lib/welcome-email";

/*
 * Replies (lib/replies.ts). Each action checks who is signed in and what they may answer itself, and
 * comes back to its page with a state (admin: ?reply=<ReplyState>&to=<id>; Help page:
 * ?replied=<StudentReplyState>&q=<id>). A reply is written to the users source first; only then is it
 * copied to Redis, so Redis never holds a reply the source lacks. Logs hold slugs and ids only.
 */

/** sent: recorded and emailed; nomail: recorded, email not configured; unsent: recorded, the email failed. */
export type ReplyState = "sent" | "nomail" | "unsent" | "empty" | "long" | "missing" | "unavailable" | "error";
export type StudentReplyState = "ok" | "empty" | "long" | "links" | "limit" | "closed" | "missing" | "unavailable" | "error";

async function record(customer: string, kind: ReplyKind, r: Omit<Reply, "id">): Promise<Reply | null> {
  try {
    const reply = await writeReply(customer, kind, r);
    await pushLive(kind === "question" ? "help:r" : "contact:r", r.scope, reply);
    return reply;
  } catch (e) {
    console.error(`[replies] ${r.scope}: reply on ${r.parent} not recorded: ${e instanceof Error ? e.message : "error"}`);
    return null;
  }
}

/** Best effort: the reply is recorded either way. */
async function markQuestion(customer: string, e: { id: string; offering: string; status: "new" | "answered"; at: string; by: string }): Promise<void> {
  try {
    await writeQuestionStatus(customer, e);
    await pushLive("help:st", e.offering, e);
  } catch (err) {
    console.error(`[replies] ${e.offering}: status of ${e.id} not saved: ${err instanceof Error ? err.message : "error"}`);
  }
}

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
  const at = new Date().toISOString();
  const reply = await record(customer, "question", { parent: id, scope: slug, from: "team", by: email, message: cleaned.message, at });
  if (!reply) done("error");
  // Always recorded: the status shown here may be a stale snapshot (no Redis), and the newest event wins.
  await markQuestion(customer, { id, offering: slug, status: "answered", at, by: email });
  const mail = composeReplyNotification({ offering: slug, offeringTitle, questionId: id, siteOrigin: await requestOrigin() });
  const sent = await sendQuestionEmail(customer, { ...mail, to: [q.email], replyTo: welcomeSender(customer).replyTo }, { priority: "essential" });
  done(sent === "sent" ? "sent" : sent === "disabled" ? "nomail" : "unsent");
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
  const at = new Date().toISOString();
  const reply = await record(customer, "contact", { parent: id, scope: site, from: "team", by: email, message: cleaned.message, at });
  if (!reply) done("error");
  // Always recorded: the status shown here may be a stale snapshot (no Redis), and the newest event wins.
  {
    const event = { id, site, status: "answered" as const, at, by: email };
    try {
      await writeContactStatus(customer, event);
      await pushLive("contact:st", site, event);
    } catch (e) {
      console.error(`[replies] ${site}: status of ${id} not saved: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  const mail = composeContactReplyEmail(message, reply, { title });
  const sent = await sendQuestionEmail(customer, { ...mail, to: [message.email], replyTo: welcomeSender(customer).replyTo }, { priority: "essential" });
  done(sent === "sent" ? "sent" : sent === "disabled" ? "nomail" : "unsent");
}

/**
 * A student answers back on their own Help question (never someone else's, never a closed one).
 * Same rules as a question: plain text, no links, counted in the day's questions. Reopens it ("new")
 * and emails the team like a question.
 */
export async function studentReplyAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  if (!isSafeSlug(slug)) redirect("/");
  const email = await getCurrentUserEmail();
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

  const at = new Date().toISOString();
  // Counted with the day's questions, before any GitHub call (lib/question-throttle.ts). Without
  // Redis, or when Redis fails, a cheap cap from the files: at most DAILY_LIMIT replies a day in one
  // conversation (reply ids are timestamps, so nothing else bounds them).
  const counted = await questionThrottleState(slug, email, at);
  if (counted === "limit") back("limit");
  if (counted === "unavailable") {
    const today = await countFilesWithPrefix(customer, [replyThreadDir("question", slug, id)], at.slice(0, 10).replace(/-/g, ""));
    if (today !== null && today >= DAILY_LIMIT) back("limit");
  }
  const reply = await record(customer, "question", { parent: id, scope: slug, from: "student", message: cleaned.message, at });
  if (!reply) {
    await releaseQuestionThrottle(slug, email, at);
    back("error");
  }
  await markQuestion(customer, { id, offering: slug, status: "new", at, by: "student" });

  const to = helpRecipients(offering.help, loadAdminsForCustomer(customer), slug, q.topic);
  const mail = composeStudentReplyEmail(q, reply, { offeringTitle: offering.title, siteOrigin: await requestOrigin() });
  const sent = await sendQuestionEmail(customer, { ...mail, to: to.length ? to : [fallbackRecipient(customer)], replyTo: email });
  if (sent === "failed") {
    await sendAlert({ title: "Help follow-up not emailed", details: { Offering: slug, Question: q.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  back("ok");
}
