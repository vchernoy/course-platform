/**
 * What a reply does, once the caller has checked who wrote it and cleaned the text: shared by the
 * site's actions (lib/reply-actions.ts) and replies by email (lib/inbound-handle.ts), so both have
 * the same effect. Not a "use server" file: these must never be callable from a browser.
 *
 * Order, as before: the reply is written to the users source first, only then copied to Redis
 * (record), then the status event, then the email. Logs hold slugs and ids only.
 */
import { loadAdminsForCustomer } from "@/lib/admins";
import { sendAlert } from "@/lib/alerts";
import type { ContactMessage } from "@/lib/contact";
import { siteRecipients } from "@/lib/contact";
import { countFilesWithPrefix, writeContactStatus, writeQuestionStatus, writeReply } from "@/lib/enrollment-writer";
import { threadReplyTo } from "@/lib/inbound-email";
import { pushLive } from "@/lib/live-store";
import type { HelpRouting } from "@/lib/help-routing";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { questionThrottleState, releaseQuestionThrottle } from "@/lib/question-throttle";
import { DAILY_LIMIT, helpRecipients, type Question } from "@/lib/questions";
import {
  composeContactFollowUpEmail,
  composeContactReplyEmail,
  composeReplyNotification,
  composeStudentReplyEmail,
  replyThreadDir,
  type Reply,
  type ReplyKind,
} from "@/lib/replies";
import { welcomeSender } from "@/lib/welcome-email";

type Via = {
  via?: "email";
  /**
   * Called right after the reply is written to the users source, before anything else (replies by
   * email mark their email handled here, so a retry after a crash doesn't record it twice).
   */
  onRecorded?: (reply: Reply) => Promise<void>;
};

/** sent: recorded and emailed; nomail: recorded, email not configured; unsent: recorded, the email failed; error: not recorded. */
export type TeamReplyResult = "sent" | "nomail" | "unsent" | "error";
/** ok: recorded (the team's email is best effort); limit: the day's limit, nothing recorded; error: not recorded. */
export type StudentReplyResult = "ok" | "limit" | "error";

async function record(customer: string, kind: ReplyKind, r: Omit<Reply, "id">, onRecorded?: Via["onRecorded"]): Promise<Reply | null> {
  try {
    const reply = await writeReply(customer, kind, r);
    if (onRecorded) await onRecorded(reply).catch(() => undefined);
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

async function markContact(customer: string, e: { id: string; site: string; status: "new" | "answered"; at: string; by: string }): Promise<void> {
  try {
    await writeContactStatus(customer, e);
    await pushLive("contact:st", e.site, e);
  } catch (err) {
    console.error(`[replies] ${e.site}: status of ${e.id} not saved: ${err instanceof Error ? err.message : "error"}`);
  }
}

/** A send skipped for the daily email budget (lib/email-budget.ts) shows as not emailed. */
const mailResult = (sent: "sent" | "disabled" | "failed" | "skipped-budget"): TeamReplyResult => (sent === "sent" ? "sent" : sent === "disabled" ? "nomail" : "unsent");

/**
 * Counted with the day's questions, before any GitHub call (lib/question-throttle.ts). Without
 * Redis, or when Redis fails, a cheap cap from the files: at most DAILY_LIMIT replies a day in one
 * conversation (reply ids are timestamps, so nothing else bounds them). `bucket` is the offering, or
 * `site:<site>` for a visitor's replies on a contact message.
 */
async function replyThrottle(customer: string, kind: ReplyKind, scope: string, parent: string, bucket: string, email: string, at: string): Promise<"ok" | "limit"> {
  const counted = await questionThrottleState(bucket, email, at);
  if (counted === "limit") return "limit";
  if (counted === "unavailable") {
    const today = await countFilesWithPrefix(customer, [replyThreadDir(kind, scope, parent)], at.slice(0, 10).replace(/-/g, ""));
    if (today !== null && today >= DAILY_LIMIT) return "limit";
  }
  return "ok";
}

/** The course team answers a Help question; the student gets a short email with a link, not the reply. */
export async function teamReplyOnQuestion(input: {
  customer: string;
  offering: { slug: string; title: string };
  question: Pick<Question, "id" | "email">;
  by: string;
  message: string;
  siteOrigin: string;
} & Via): Promise<TeamReplyResult> {
  const { customer, offering, question: q, by } = input;
  const at = new Date().toISOString();
  const reply = await record(customer, "question", { parent: q.id, scope: offering.slug, from: "team", by, message: input.message, at, ...(input.via ? { via: input.via } : {}) }, input.onRecorded);
  if (!reply) return "error";
  // Always recorded: the status shown may be a stale snapshot (no Redis), and the newest event wins.
  await markQuestion(customer, { id: q.id, offering: offering.slug, status: "answered", at, by });
  const mail = composeReplyNotification({ offering: offering.slug, offeringTitle: offering.title, questionId: q.id, siteOrigin: input.siteOrigin });
  const replyTo = threadReplyTo({ customer, kind: "question", scope: offering.slug, id: q.id, audience: "student" }, welcomeSender(customer).replyTo);
  // To the student: essential in the daily email budget.
  return mailResult(await sendQuestionEmail(customer, { ...mail, to: [q.email], replyTo }, { priority: "essential" }));
}

/**
 * The team answers a site contact message. The visitor may have no account, so the reply itself is
 * emailed to their address (reply-to the conversation, else the customer's support address). The
 * admin's own address is never in it.
 */
export async function teamReplyOnContact(input: {
  customer: string;
  site: string;
  message: ContactMessage;
  title: string;
  by: string;
  text: string;
} & Via): Promise<TeamReplyResult> {
  const { customer, site, message: m, by } = input;
  const at = new Date().toISOString();
  const reply = await record(customer, "contact", { parent: m.id, scope: site, from: "team", by, message: input.text, at, ...(input.via ? { via: input.via } : {}) }, input.onRecorded);
  if (!reply) return "error";
  await markContact(customer, { id: m.id, site, status: "answered", at, by });
  return deliverContactReply(customer, site, m, reply, input.title);
}

/**
 * Emails a team reply on a contact message to the visitor (the reply itself, their message quoted),
 * reply-to the conversation (else the customer's support address). Also "Email it again" in the admin.
 */
export async function deliverContactReply(customer: string, site: string, m: ContactMessage, reply: Pick<Reply, "message">, title: string): Promise<TeamReplyResult> {
  const mail = composeContactReplyEmail(m, reply, { title });
  const replyTo = threadReplyTo({ customer, kind: "contact", scope: site, id: m.id, audience: "student" }, welcomeSender(customer).replyTo);
  // To the visitor: essential in the daily email budget.
  return mailResult(await sendQuestionEmail(customer, { ...mail, to: [m.email], replyTo }, { priority: "essential" }));
}

/**
 * A student answers back on their own Help question (the caller checked it is theirs and open).
 * Counted in the day's questions; reopens it ("new") and emails the team like a question, reply-to
 * the conversation (else the student).
 */
export async function studentReplyOnQuestion(input: {
  customer: string;
  offering: { slug: string; title: string; help?: HelpRouting };
  question: Pick<Question, "id" | "offering" | "topic" | "email">;
  email: string;
  message: string;
  siteOrigin: string;
} & Via): Promise<StudentReplyResult> {
  const { customer, offering, question: q, email } = input;
  const slug = offering.slug;
  const at = new Date().toISOString();
  if ((await replyThrottle(customer, "question", slug, q.id, slug, email, at)) === "limit") return "limit";
  const reply = await record(customer, "question", { parent: q.id, scope: slug, from: "student", message: input.message, at, ...(input.via ? { via: input.via } : {}) }, input.onRecorded);
  if (!reply) {
    await releaseQuestionThrottle(slug, email, at);
    return "error";
  }
  await markQuestion(customer, { id: q.id, offering: slug, status: "new", at, by: "student" });

  const to = helpRecipients(offering.help, loadAdminsForCustomer(customer), slug, q.topic);
  const mail = composeStudentReplyEmail(q, reply, { offeringTitle: offering.title, siteOrigin: input.siteOrigin });
  const replyTo = threadReplyTo({ customer, kind: "question", scope: slug, id: q.id, audience: "team" }, email);
  const sent = await sendQuestionEmail(customer, { ...mail, to: to.length ? to : [fallbackRecipient(customer)], replyTo });
  if (sent === "failed") {
    await sendAlert({ title: "Help follow-up not emailed", details: { Offering: slug, Question: q.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  return "ok";
}

/**
 * A visitor answers back on their contact message (only by email: they have no page). Same limits
 * as a student's reply, counted per site; reopens it and emails the same people as the message.
 */
export async function visitorReplyOnContact(input: {
  customer: string;
  site: string;
  message: ContactMessage;
  /** The course of the message (its form's offering), for Help's "other" routing; else the site's owners. */
  offering?: { slug: string; help?: HelpRouting };
  title: string;
  text: string;
  siteOrigin: string;
} & Via): Promise<StudentReplyResult> {
  const { customer, site, message: m } = input;
  const at = new Date().toISOString();
  const bucket = `site:${site}`;
  if ((await replyThrottle(customer, "contact", site, m.id, bucket, m.email, at)) === "limit") return "limit";
  const reply = await record(customer, "contact", { parent: m.id, scope: site, from: "student", message: input.text, at, ...(input.via ? { via: input.via } : {}) }, input.onRecorded);
  if (!reply) {
    await releaseQuestionThrottle(bucket, m.email, at);
    return "error";
  }
  await markContact(customer, { id: m.id, site, status: "new", at, by: "visitor" });

  const admins = loadAdminsForCustomer(customer);
  const to = input.offering ? helpRecipients(input.offering.help, admins, input.offering.slug, "other") : siteRecipients(admins, site);
  const mail = composeContactFollowUpEmail(m, reply, { title: input.title, siteOrigin: input.siteOrigin });
  const replyTo = threadReplyTo({ customer, kind: "contact", scope: site, id: m.id, audience: "team" }, m.email);
  const sent = await sendQuestionEmail(customer, { ...mail, to: to.length ? to : [fallbackRecipient(customer)], replyTo });
  if (sent === "failed") {
    await sendAlert({ title: "Contact follow-up not emailed", details: { Site: site, Message: m.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  return "ok";
}
