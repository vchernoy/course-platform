/**
 * "Write to us" from a site page (`<ContactForm />`): a would-be student who is not enrolled asks the
 * course team a question. The sibling of Help-page questions (lib/questions.ts), stored apart so the
 * team can tell them apart. One YAML file per message in the customer's private users source (the
 * enrollments source in sources.yaml), never in the public repo:
 *
 *   config/contact/<site>/<yyyy-mm>/<id>.yaml           the message
 *   config/contact-status/<site>/<id>/<ms>.yaml          each status change (new/answered/closed)
 *
 * Both are written once and never overwritten. The id is `<yyyymmdd>-<sha256(email)[0..12]>-<n>`
 * (the same shape as question ids), n from 1 to EMAIL_DAILY_LIMIT, so the per-email daily limit
 * holds in the files too. No email in any path or commit message.
 */
import yaml from "yaml";
import { assignmentGrantsSiteSlug, type AdminsConfig } from "@/lib/admins";
import { cleanMessage, isQuestionId, isQuestionStatus, MAX_MESSAGE, questionId, type QuestionStatus } from "@/lib/questions";
import { MAX_EMAIL, MAX_NAME } from "@/lib/contact-shared";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

export { cleanMessage, MAX_MESSAGE };

export const CONTACT_DIR = "config/contact";
export const CONTACT_STATUS_DIR = "config/contact-status";

/** Messages a day per email (also the number of ids a day, so the files hold it without Redis). */
export const EMAIL_DAILY_LIMIT = 3;
/** Messages a day per IP address (Redis only). */
export const IP_DAILY_LIMIT = 5;
/** Messages a day per site, from everyone together (Redis only). */
export const SITE_DAILY_LIMIT = 50;
export { CONTACT_STATES, isContactState, MAX_EMAIL, MAX_NAME, type ContactState } from "@/lib/contact-shared";

export type ContactMessage = {
  id: string;
  /** The site and page the form is on. */
  site: string;
  page: string;
  /** The course the form is about (`offering=` on the form), when it names one. */
  offering?: string;
  name?: string;
  /** The reply-to address: the account's verified email when signed in, else what the visitor typed. */
  email: string;
  /** Whether `email` is the signed-in account's verified address. */
  verified: boolean;
  message: string;
  /** ISO time it was sent. */
  at: string;
};

export type ContactStatusEvent = { id: string; site: string; status: QuestionStatus; at: string; by: string };
export type ContactWithStatus = ContactMessage & { status: QuestionStatus; statusAt?: string; statusBy?: string };

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

/** The visitor's typed email, or null when it isn't a plausible single address. */
export function cleanContactEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim();
  return e.length <= MAX_EMAIL && EMAIL_RE.test(e) ? e : null;
}

/** The optional name: one line, control characters removed. */
export function cleanContactName(raw: unknown): { name?: string } | { error: "long" } {
  if (typeof raw !== "string") return {};
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return {};
  if (name.length > MAX_NAME) return { error: "long" };
  return { name };
}

/** The id for the n-th message of this email on this (UTC) day. */
export function contactId(email: string, atIso: string, n: number): string {
  return questionId(email, atIso, n);
}

export function contactPath(m: Pick<ContactMessage, "site" | "id" | "at">): string {
  return `${CONTACT_DIR}/${m.site}/${m.at.slice(0, 7)}/${m.id}.yaml`;
}

export function contactStatusPath(e: Pick<ContactStatusEvent, "site" | "id" | "at">): string {
  return `${CONTACT_STATUS_DIR}/${e.site}/${e.id}/${Date.parse(e.at)}.yaml`;
}

const isPageSlug = (v: unknown): v is string => typeof v === "string" && (v === "index" || isSafeSlug(v));

export function validateContactMessage(raw: unknown): ContactMessage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("contact message must be a mapping");
  const o = raw as Record<string, unknown>;
  if (!isQuestionId(o.id)) throw new Error("bad contact id");
  if (typeof o.site !== "string" || !isSafeSlug(o.site)) throw new Error("bad site");
  if (!isPageSlug(o.page)) throw new Error("bad page");
  if (o.offering !== undefined && (typeof o.offering !== "string" || !isSafeSlug(o.offering))) throw new Error("bad offering");
  if (o.name !== undefined && (typeof o.name !== "string" || !o.name.trim() || o.name.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(o.name))) throw new Error("bad name");
  if (typeof o.email !== "string" || o.email.length > MAX_EMAIL || !EMAIL_RE.test(o.email)) throw new Error("bad email");
  if (typeof o.verified !== "boolean") throw new Error("bad verified");
  if (typeof o.message !== "string" || !o.message.trim() || o.message.length > MAX_MESSAGE) throw new Error("bad message");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  return {
    id: o.id,
    site: o.site,
    page: o.page,
    ...(o.offering ? { offering: o.offering as string } : {}),
    ...(o.name ? { name: o.name as string } : {}),
    email: o.email,
    verified: o.verified,
    message: o.message,
    at: o.at,
  };
}

export function validateContactStatus(raw: unknown): ContactStatusEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("status must be a mapping");
  const o = raw as Record<string, unknown>;
  if (!isQuestionId(o.id)) throw new Error("bad contact id");
  if (typeof o.site !== "string" || !isSafeSlug(o.site)) throw new Error("bad site");
  if (!isQuestionStatus(o.status)) throw new Error("bad status");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  if (typeof o.by !== "string" || !o.by) throw new Error("bad author");
  return { id: o.id, site: o.site, status: o.status, at: o.at, by: o.by };
}

export function serializeContactMessage(m: ContactMessage): string {
  validateContactMessage(m);
  return "# A visitor's message from a site contact form. Written once by the platform.\n" + yaml.stringify(m, { lineWidth: 0 });
}

export function serializeContactStatus(e: ContactStatusEvent): string {
  validateContactStatus(e);
  return yaml.stringify(e, { lineWidth: 0 });
}

/** Messages with their latest status (by time), newest first. */
export function foldContactMessages(messages: readonly ContactMessage[], events: readonly ContactStatusEvent[]): ContactWithStatus[] {
  const latest = new Map<string, ContactStatusEvent>();
  for (const e of events) {
    const key = `${e.site}/${e.id}`;
    const prev = latest.get(key);
    if (!prev || Date.parse(e.at) >= Date.parse(prev.at)) latest.set(key, e);
  }
  const seen = new Set<string>();
  const out: ContactWithStatus[] = [];
  for (const m of messages) {
    const key = `${m.site}/${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const e = latest.get(key);
    out.push(e ? { ...m, status: e.status, statusAt: e.at, statusBy: e.by } : { ...m, status: "new" });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id));
}

/** A site's team for messages without an offering: the site's owners in admins.yaml. */
export function siteRecipients(admins: AdminsConfig, siteSlug: string): string[] {
  const out = new Set<string>();
  for (const a of admins.admins) {
    if (a.assignments.some((x) => x.role === "owner" && assignmentGrantsSiteSlug(x, siteSlug))) out.add(normalizeEmail(a.email));
  }
  return [...out].sort();
}

/**
 * The `offering` values of the `<ContactForm>` tags in a page's MDX (undefined for a form without
 * one). The server accepts a message only for a form the page really has, so a script can't pick
 * another course's team, or post for a page without a form.
 */
export function contactFormsInSource(source: string): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  for (const m of source.matchAll(/<ContactForm\b([^>]*)>/g)) {
    const attr = /\boffering\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(m[1] ?? "");
    out.push(attr ? (attr[1] ?? attr[2] ?? "").trim() || undefined : undefined);
  }
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The email to the team. Reply-to is the visitor (set by the caller); this only holds the message.
 * An address the visitor typed is marked unverified, so nobody mistakes it for an account.
 */
export function composeContactEmail(
  m: ContactMessage,
  ctx: { siteTitle: string; offeringTitle?: string; pageTitle?: string; siteOrigin: string }
): { subject: string; text: string; html: string } {
  const firstLine = m.message.split("\n")[0]!.slice(0, 60);
  const subject = `[${ctx.offeringTitle ?? ctx.siteTitle}] Contact form: ${firstLine}${m.message.length > firstLine.length ? "…" : ""}`;
  const inbox = `${ctx.siteOrigin}/admin/sites/${m.site}/messages`;
  const pageUrl = `${ctx.siteOrigin}/s/${m.site}${m.page === "index" ? "" : `/${m.page}`}`;
  const head = [
    `From: ${m.name ? `${m.name} <${m.email}>` : m.email}`,
    m.verified ? "Email: verified (signed in)" : "Email: typed by the visitor, not verified",
    `Page: ${ctx.pageTitle ?? m.page} (${pageUrl})`,
    ...(ctx.offeringTitle ? [`Course: ${ctx.offeringTitle}`] : []),
  ];
  const text = `${head.join("\n")}\n\n${m.message}\n\n—\nReply to this email to answer ${m.email}. All messages: ${inbox}\n`;
  const html =
    `<p style="color:#52525b;font-size:13px">${head.map(escapeHtml).join("<br>")}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(m.message)}</div>` +
    `<p style="color:#71717a;font-size:12px">Reply to this email to answer ${escapeHtml(m.email)}. <a href="${escapeHtml(inbox)}">All messages</a></p>`;
  return { subject, text, html };
}
