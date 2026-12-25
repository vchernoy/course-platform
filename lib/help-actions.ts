"use server";

import { redirect } from "next/navigation";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { loadAdminsForCustomer } from "@/lib/admins";
import { sendAlert } from "@/lib/alerts";
import { canViewOffering, getCurrentPerson, getCurrentUserEmail, loadOfferingForViewer } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { enrollmentsWritable, writeQuestion, writeQuestionStatus } from "@/lib/enrollment-writer";
import { threadReplyTo } from "@/lib/inbound-email";
import { pushLive } from "@/lib/live-store";
import { findLessonMeta } from "@/lib/offerings";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { noteQuestionLimit, questionThrottle, releaseQuestionThrottle } from "@/lib/question-throttle";
import { cleanMessage, composeQuestionEmail, helpRecipients, isQuestionId, isQuestionStatus, isQuestionTopic } from "@/lib/questions";
import { requestOrigin } from "@/lib/request-origin";
import { isSafeSlug } from "@/lib/slug";
import { HONEYPOT_FIELD } from "@/lib/subscribe";

/** ?asked= states shown on the Help page. */
export type AskState = "ok" | "empty" | "long" | "links" | "limit" | "unavailable" | "error";

function back(slug: string, state: AskState, page?: string): never {
  const q = new URLSearchParams({ asked: state, ...(page ? { page } : {}) });
  redirect(`/offerings/${slug}/help?${q.toString()}#ask`);
}

/** A signed-in student (or an owner/editor) asks the course team a question. */
export async function askQuestionAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  if (!isSafeSlug(slug)) redirect("/");
  const { email, name } = await getCurrentPerson();
  if (!email || !(await canViewOffering(email, slug))) redirect(`/offerings/${slug}`);
  let offering;
  try {
    // As this person sees it, so a question never names a page that is hidden from them.
    ({ offering } = await loadOfferingForViewer(slug));
  } catch {
    redirect("/");
  }
  const rawPage = String(formData.get("page") ?? "");
  const page = rawPage && isSafeSlug(rawPage) && findLessonMeta(offering, rawPage) ? rawPage : undefined;
  // Bots fill the hidden field; pretend it worked.
  if (String(formData.get(HONEYPOT_FIELD) ?? "")) back(slug, "ok");
  const topic = formData.get("topic");
  if (!isQuestionTopic(topic)) back(slug, "empty", page);
  const cleaned = cleanMessage(formData.get("message"));
  if ("error" in cleaned) back(slug, cleaned.error, page);

  const customer = customerOfOffering(slug);
  if (!customer || !enrollmentsWritable(customer)) back(slug, "unavailable", page);

  // Before any GitHub call: past today's limit, a script posting the form costs the token nothing (#103).
  const at = new Date().toISOString();
  if ((await questionThrottle(slug, email, at)) === "limit") back(slug, "limit", page);

  let written;
  try {
    written = await writeQuestion(customer, { offering: slug, topic, ...(page ? { page } : {}), email, ...(name ? { name } : {}), message: cleaned.message, at });
  } catch (e) {
    console.error(`[help] ${slug}: could not record a question: ${e instanceof Error ? e.message : "error"}`);
    // Not recorded: the try doesn't count against today's limit.
    await releaseQuestionThrottle(slug, email, at);
    back(slug, "error", page);
  }
  if (written.result === "limit") {
    noteQuestionLimit(slug, email, at);
    back(slug, "limit", page);
  }

  const q = written.question;
  // Recorded: the instant copy lets the asker (and the team) see it before the next deploy.
  await pushLive("help:q", slug, q);
  const to = helpRecipients(offering.help, loadAdminsForCustomer(customer), slug, topic);
  const mail = composeQuestionEmail(q, {
    offeringTitle: offering.title,
    pageTitle: page ? findLessonMeta(offering, page)?.title : undefined,
    siteOrigin: await requestOrigin(),
    asker: name ? `${name} <${email}>` : email,
  });
  // Reply-to the conversation when replies by email are set up (lib/inbound-email.ts), else the student.
  const replyTo = threadReplyTo({ customer, kind: "question", scope: slug, id: q.id, audience: "team" }, email);
  const sent = await sendQuestionEmail(customer, { ...mail, to: to.length ? to : [fallbackRecipient(customer)], replyTo });
  // Recorded either way (the admin inbox has it); tell the operator when the email didn't go out.
  if (sent === "failed") {
    await sendAlert({ title: "Help question not emailed", details: { Offering: slug, Question: q.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  back(slug, "ok");
}

/** Owners and editors mark a question answered, closed, or new again. */
export async function setQuestionStatusAction(formData: FormData): Promise<void> {
  const slug = String(formData.get("offering") ?? "");
  const id = formData.get("id");
  const status = formData.get("status");
  if (!isSafeSlug(slug)) redirect("/admin");
  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, slug)) redirect("/admin");
  const customer = customerOfOffering(slug);
  if (!customer || !isQuestionId(id) || !isQuestionStatus(status)) redirect(`/admin/offerings/${slug}/questions`);
  let state = "saved";
  try {
    const event = { id, offering: slug, status, at: new Date().toISOString(), by: email };
    await writeQuestionStatus(customer, event);
    await pushLive("help:st", slug, event);
  } catch (e) {
    console.error(`[help] ${slug}: status of ${id} not saved: ${e instanceof Error ? e.message : "error"}`);
    state = "error";
  }
  redirect(`/admin/offerings/${slug}/questions?status=${state}&to=${id}#q-${id}`);
}
