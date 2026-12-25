/**
 * Replies on Help questions (lib/questions.ts) and site contact messages (lib/contact.ts): the course
 * team answers in the admin, a student answers back on the Help page. A conversation is the message
 * plus its replies, oldest first. Pure: no I/O (the writer is lib/enrollment-writer.ts writeReply,
 * the loaders lib/enrollment-records.ts, the instant copy lib/live-store.ts).
 *
 * Durable copy: one YAML file per reply in the customer's private users source, written once:
 *
 *   config/question-replies/<offering>/<yyyy-mm>/<question id>/<at-compact>-<n>.yaml
 *   config/contact-replies/<site>/<yyyy-mm>/<message id>/<at-compact>-<n>.yaml
 *
 * <yyyy-mm> is the parent's month (from its id), so a conversation stays in one folder. A reply's id
 * is its file name: the time it was written (yyyymmddThhmmssmmmZ) and n (1..9, the first free one).
 * No email in any path or commit message.
 */
import yaml from "yaml";
import { cleanName } from "@/lib/account-name";
import { isStrictEmail } from "@/lib/email-address";
import { isQuestionId, MAX_MESSAGE, TOPIC_LABEL, type Question } from "@/lib/questions";
import { contactAdminUrl, type ContactMessage } from "@/lib/contact";
import { isSafeSlug } from "@/lib/slug";

export const QUESTION_REPLIES_DIR = "config/question-replies";
export const CONTACT_REPLIES_DIR = "config/contact-replies";
/** Tries for a free reply id within the same millisecond. */
export const REPLY_TRIES = 9;

/** "question": on a Help question (scope = offering); "contact": on a site contact message (scope = site). */
export type ReplyKind = "question" | "contact";

export type Reply = {
  id: string;
  /** The question's or the contact message's id. */
  parent: string;
  /** The offering (Help questions) or the site (contact messages). */
  scope: string;
  from: "team" | "student";
  /** The admin who wrote a team reply; none for a student's. */
  by?: string;
  /**
   * A student's or visitor's name with this reply: on the site the one on their account, by email the
   * one their mail program put in the From line (their own words: shown as such, never matched).
   */
  name?: string;
  message: string;
  /** ISO time it was written. */
  at: string;
  /** "email": sent by replying to a platform email (lib/inbound-email.ts), not on the site. */
  via?: "email";
};

const REPLY_ID_RE = /^\d{8}T\d{9}Z-[1-9]$/;

export function isReplyId(v: unknown): v is string {
  return typeof v === "string" && REPLY_ID_RE.test(v);
}

/** 2027-03-02T10:15:00.123Z -> 20270302T101500123Z */
export function compactTime(atIso: string): string {
  const d = new Date(atIso);
  if (Number.isNaN(d.getTime())) throw new Error("bad time");
  return d.toISOString().replace(/[-:.]/g, "");
}

export function replyId(atIso: string, n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > REPLY_TRIES) throw new Error("bad reply number");
  return `${compactTime(atIso)}-${n}`;
}

/** The parent's month folder, from its id (yyyymmdd-…). */
function parentMonth(parent: string): string {
  return `${parent.slice(0, 4)}-${parent.slice(4, 6)}`;
}

export function replyDir(kind: ReplyKind): string {
  return kind === "question" ? QUESTION_REPLIES_DIR : CONTACT_REPLIES_DIR;
}

/** The folder of one conversation's replies. */
export function replyThreadDir(kind: ReplyKind, scope: string, parent: string): string {
  if (!isQuestionId(parent) || !isSafeSlug(scope)) throw new Error("bad reply path");
  return `${replyDir(kind)}/${scope}/${parentMonth(parent)}/${parent}`;
}

export function replyPath(kind: ReplyKind, r: Pick<Reply, "id" | "parent" | "scope">): string {
  if (!isReplyId(r.id)) throw new Error("bad reply path");
  return `${replyThreadDir(kind, r.scope, r.parent)}/${r.id}.yaml`;
}

/**
 * A team reply as stored and sent: plain text like a question, but links are fine (the team sends
 * them), at most MAX_MESSAGE characters.
 */
export function cleanTeamReply(raw: unknown): { message: string } | { error: "empty" | "long" } {
  if (typeof raw !== "string") return { error: "empty" };
  const message = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!message) return { error: "empty" };
  if (message.length > MAX_MESSAGE) return { error: "long" };
  return { message };
}

export function validateReply(raw: unknown): Reply {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("reply must be a mapping");
  const o = raw as Record<string, unknown>;
  if (!isReplyId(o.id)) throw new Error("bad reply id");
  if (!isQuestionId(o.parent)) throw new Error("bad parent id");
  if (typeof o.scope !== "string" || !isSafeSlug(o.scope)) throw new Error("bad scope");
  if (o.from !== "team" && o.from !== "student") throw new Error("bad from");
  if (o.from === "team" && !isStrictEmail(o.by)) throw new Error("bad author");
  if (o.from === "student" && o.by !== undefined) throw new Error("a student's reply has no author");
  if (typeof o.message !== "string" || !o.message.trim() || o.message.length > MAX_MESSAGE) throw new Error("bad message");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  if (!o.id.startsWith(`${compactTime(o.at)}-`)) throw new Error("reply id doesn't match its time");
  if (o.via !== undefined && o.via !== "email") throw new Error("bad via");
  // An unusable name is left out; the reply stays.
  const name = o.from === "student" ? cleanName(o.name) : undefined;
  return {
    id: o.id,
    parent: o.parent,
    scope: o.scope,
    from: o.from,
    ...(o.from === "team" ? { by: o.by as string } : {}),
    ...(name ? { name } : {}),
    message: o.message,
    at: o.at,
    ...(o.via ? { via: o.via } : {}),
  };
}

export function serializeReply(r: Reply): string {
  validateReply(r);
  const where = r.via === "email" ? " (by email)" : "";
  const head = r.from === "team" ? `# The course team's reply${where}. Written once by the platform.\n` : `# A student's or visitor's reply${where || " on the site"}. Written once by the platform.\n`;
  return head + yaml.stringify(r, { lineWidth: 0 });
}

/**
 * Replies from the users source and from the instant copy (Redis), as conversations: by parent id,
 * each without repeats (same id) and oldest first.
 */
export function mergeReplies(...lists: readonly (readonly Reply[])[]): Map<string, Reply[]> {
  const seen = new Set<string>();
  const out = new Map<string, Reply[]>();
  for (const list of lists) {
    for (const r of list) {
      const key = `${r.scope}/${r.parent}/${r.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const thread = out.get(r.parent) ?? [];
      thread.push(r);
      out.set(r.parent, thread);
    }
  }
  for (const thread of out.values()) thread.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The Help page's link to one question's conversation. */
export function questionThreadUrl(siteOrigin: string, offering: string, questionId: string): string {
  return `${siteOrigin}/offerings/${offering}/help#q-${questionId}`;
}

/**
 * To the student, when the team replied to a Help question: only a link, never the reply itself
 * (it is read signed in, on the Help page).
 */
export function composeReplyNotification(ctx: { offering: string; offeringTitle: string; questionId: string; siteOrigin: string }): { subject: string; text: string; html: string } {
  const url = questionThreadUrl(ctx.siteOrigin, ctx.offering, ctx.questionId);
  const subject = `Reply to your question about ${ctx.offeringTitle}`;
  const text = `The course team replied to your question. Open it here: ${url}\n\nSign in with this email address to see the conversation.\n`;
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#18181b;max-width:560px">` +
    `<p>The course team replied to your question. <a href="${escapeHtml(url)}">Open it here</a>: ${escapeHtml(url)}</p>` +
    `<p style="color:#71717a;font-size:13px">Sign in with this email address to see the conversation.</p></div>`;
  return { subject, text, html };
}

/**
 * To a visitor who wrote through a site contact form, when the team replied in the admin. They may
 * have no account, so the reply itself goes by email, with their message quoted under it.
 */
export function composeContactReplyEmail(
  m: Pick<ContactMessage, "message" | "name">,
  reply: Pick<Reply, "message">,
  ctx: { title: string }
): { subject: string; text: string; html: string } {
  const firstLine = m.message.split("\n")[0]!.slice(0, 60);
  const subject = `Re: ${firstLine}${m.message.length > firstLine.length ? "…" : ""} (${ctx.title})`;
  const greeting = m.name ? `Hi ${m.name},` : "Hi,";
  const quoted = m.message
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  const text = `${greeting}\n\n${reply.message}\n\n—\n${ctx.title}\n\nYou wrote:\n${quoted}\n`;
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#18181b;max-width:560px">` +
    `<p>${escapeHtml(greeting)}</p>` +
    `<div style="white-space:pre-wrap">${escapeHtml(reply.message)}</div>` +
    `<p style="color:#52525b">— ${escapeHtml(ctx.title)}</p>` +
    `<p style="color:#71717a;font-size:13px">You wrote:</p>` +
    `<blockquote style="margin:0;padding-left:12px;border-left:3px solid #e4e4e7;color:#52525b;white-space:pre-wrap">${escapeHtml(m.message)}</blockquote></div>`;
  return { subject, text, html };
}

/** To the team, when a student answered back on the Help page (reply-to the student, like a question). */
export function composeStudentReplyEmail(
  q: Pick<Question, "id" | "offering" | "topic" | "email" | "name">,
  reply: Pick<Reply, "message">,
  ctx: { offeringTitle: string; siteOrigin: string }
): { subject: string; text: string; html: string } {
  const firstLine = reply.message.split("\n")[0]!.slice(0, 60);
  const subject = `[${ctx.offeringTitle}] Follow-up: ${firstLine}${reply.message.length > firstLine.length ? "…" : ""}`;
  const thread = `${ctx.siteOrigin}/admin/offerings/${q.offering}/questions?show=all#q-${q.id}`;
  const head = [`From: ${q.name ? `${q.name} <${q.email}>` : q.email}`, `Topic: ${TOPIC_LABEL[q.topic]}`, "A follow-up on an earlier question."];
  const text = `${head.join("\n")}\n\n${reply.message}\n\n—\nThe whole conversation, and a reply the student sees in the course: ${thread}\n`;
  const html =
    `<p style="color:#52525b;font-size:13px">${head.map(escapeHtml).join("<br>")}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(reply.message)}</div>` +
    `<p style="color:#71717a;font-size:12px"><a href="${escapeHtml(thread)}">The whole conversation</a>, and a reply the student sees in the course.</p>`;
  return { subject, text, html };
}

/**
 * To the team, when a visitor answered a site contact message by email (lib/inbound-email.ts):
 * their reply, with a link to the conversation in the admin.
 */
export function composeContactFollowUpEmail(
  m: Pick<ContactMessage, "id" | "site" | "offering" | "email" | "name" | "verified">,
  reply: Pick<Reply, "message">,
  ctx: { title: string; siteOrigin: string }
): { subject: string; text: string; html: string } {
  const firstLine = reply.message.split("\n")[0]!.slice(0, 60);
  const subject = `[${ctx.title}] Contact follow-up: ${firstLine}${reply.message.length > firstLine.length ? "…" : ""}`;
  // The course's Questions page for a message about a course (its Help recipients get this email).
  const thread = contactAdminUrl(ctx.siteOrigin, m);
  const head = [
    `From: ${m.name ? `${m.name} <${m.email}>` : m.email}`,
    m.verified ? "Email: verified (signed in)" : "Email: typed by the visitor, not verified",
    "A follow-up on an earlier contact message, sent by email.",
  ];
  const text = `${head.join("\n")}\n\n${reply.message}\n\n—\nThe whole conversation: ${thread}\n`;
  const html =
    `<p style="color:#52525b;font-size:13px">${head.map(escapeHtml).join("<br>")}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(reply.message)}</div>` +
    `<p style="color:#71717a;font-size:12px"><a href="${escapeHtml(thread)}">The whole conversation</a></p>`;
  return { subject, text, html };
}
