import { publicSitePath } from "@/lib/site-mount";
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
 * (the same shape as question ids; a typed address is hashed apart from a verified one), n from 1
 * to EMAIL_DAILY_LIMIT, so the per-email daily limit holds in the files too. No email in any path or commit message.
 */
import yaml from "yaml";
import { cleanName } from "@/lib/account-name";
import { assignmentGrantsSiteSlug, type AdminsConfig } from "@/lib/admins";
import { cleanMessage, isQuestionId, isQuestionStatus, MAX_MESSAGE, questionId, type QuestionStatus } from "@/lib/questions";
import { MAX_EMAIL, MAX_NAME } from "@/lib/contact-shared";
import { isStrictEmail } from "@/lib/email-address";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

export { cleanMessage, MAX_MESSAGE };

export const CONTACT_DIR = "config/contact";
export const CONTACT_STATUS_DIR = "config/contact-status";

/**
 * Daily limits (UTC day). Anonymous visitors (a typed, unverified email) and signed-in ones (their
 * verified account email) have separate allowances, so anonymous spam can't lock students out.
 * The Redis ones are checked first (lib/contact-throttle.ts); the stored ones hold without Redis.
 */
/** Messages a day per email, in each allowance (also the number of ids a day, so the files hold it). */
export const EMAIL_DAILY_LIMIT = 3;
/** Anonymous messages a day per IP address (IPv6: per /64). Redis. */
export const IP_DAILY_LIMIT = 5;
/** Anonymous messages a day per site, and per customer across all its sites. Redis. */
export const ANON_SITE_DAILY_LIMIT = 30;
export const ANON_CUSTOMER_DAILY_LIMIT = 50;
/** Signed-in messages a day per site, and per customer across all its sites. Redis. */
export const VERIFIED_SITE_DAILY_LIMIT = 100;
export const VERIFIED_CUSTOMER_DAILY_LIMIT = 200;
/**
 * Stored messages a day (both kinds), per site and per customer, counted in the users source before
 * writing: the cap that needs no Redis. Above the Redis caps added up, so with Redis it never binds.
 */
export const STORED_SITE_DAILY_LIMIT = ANON_SITE_DAILY_LIMIT + VERIFIED_SITE_DAILY_LIMIT;
export const STORED_CUSTOMER_DAILY_LIMIT = ANON_CUSTOMER_DAILY_LIMIT + VERIFIED_CUSTOMER_DAILY_LIMIT;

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

/**
 * The visitor's typed email, or null unless it is a strict single address (lib/email-address.ts):
 * it becomes the reply-to of the team's email and a `mailto:` link in the admin, so nothing like
 * `a@example.com?bcc=…` may pass.
 */
export function cleanContactEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim();
  return e.length <= MAX_EMAIL && isStrictEmail(e) ? e : null;
}

/** The optional name, made safe to show (lib/account-name.ts cleanName): none when nothing readable is left, or when it is an address or a link. */
export function cleanContactName(raw: unknown): { name?: string } | { error: "long" } {
  if (typeof raw !== "string") return {};
  if (raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().length > MAX_NAME) return { error: "long" };
  const name = cleanName(raw);
  return name ? { name } : {};
}

/**
 * The id for the n-th message of this email on this (UTC) day. A typed (unverified) address gets
 * other ids than the same verified one, so a stranger typing a student's email can't use up the
 * student's ids for the day.
 */
export function contactId(email: string, atIso: string, n: number, verified: boolean): string {
  return questionId(verified ? email : `unverified:${email}`, atIso, n);
}

/** The folder of one site's messages of one month (ids start with the day: yyyymmdd). */
export function contactMonthDir(site: string, atIso: string): string {
  return `${CONTACT_DIR}/${site}/${atIso.slice(0, 7)}`;
}

export function contactPath(m: Pick<ContactMessage, "site" | "id" | "at">): string {
  return `${contactMonthDir(m.site, m.at)}/${m.id}.yaml`;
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
  // Read back from storage too: a hand-edited or old file with a loose address is skipped.
  if (typeof o.email !== "string" || o.email.length > MAX_EMAIL || !isStrictEmail(o.email)) throw new Error("bad email");
  if (typeof o.verified !== "boolean") throw new Error("bad verified");
  if (typeof o.message !== "string" || !o.message.trim() || o.message.length > MAX_MESSAGE) throw new Error("bad message");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  // Messages stored before names were cleaned: an unusable name is left out, the message stays.
  const name = cleanName(o.name);
  return {
    id: o.id,
    site: o.site,
    page: o.page,
    ...(o.offering ? { offering: o.offering as string } : {}),
    ...(name ? { name } : {}),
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

/** The page a form is on, from the submitted `site` and `page`, or null when they aren't slugs. */
export function contactPagePath(site: unknown, page: unknown): string | null {
  if (typeof site !== "string" || !isSafeSlug(site)) return null;
  if (page === "index" || page === "" || page === undefined || page === null) return publicSitePath(site);
  return typeof page === "string" && isSafeSlug(page) ? publicSitePath(site, page) : null;
}

/**
 * The admin page where the team that gets a contact message's emails can open it: for a message
 * about a course, that course's Questions page ("From site contact forms"), since its emails go to
 * the course's Help recipients, who may have no rights on the site; else the site's Messages page
 * (its owners). `?show=all` keeps it in view once it is no longer new; `#c-<id>` is its anchor on both.
 */
export function contactAdminUrl(siteOrigin: string, m: Pick<ContactMessage, "id" | "site" | "offering">): string {
  const page = m.offering ? `/admin/offerings/${m.offering}/questions` : `/admin/sites/${m.site}/messages`;
  return `${siteOrigin}${page}?show=all#c-${m.id}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The email to the team. Reply-to is the visitor (set by the caller); this only holds the message.
 * An address the visitor typed is marked unverified, so nobody mistakes it for an account; the name is
 * cleaned, so its characters can't reorder or hide that note.
 */
export function composeContactEmail(
  m: ContactMessage,
  ctx: { siteTitle: string; offeringTitle?: string; pageTitle?: string; siteOrigin: string }
): { subject: string; text: string; html: string } {
  const firstLine = m.message.split("\n")[0]!.slice(0, 60);
  const subject = `[${ctx.offeringTitle ?? ctx.siteTitle}] Contact form: ${firstLine}${m.message.length > firstLine.length ? "…" : ""}`;
  const inbox = contactAdminUrl(ctx.siteOrigin, m);
  const pageUrl = `${ctx.siteOrigin}${publicSitePath(m.site, m.page)}`;
  const name = cleanName(m.name);
  const head = [
    `From: ${name ? `${name} <${m.email}>` : m.email}`,
    m.verified ? "Email: verified (signed in)" : "Email: typed by the visitor, not verified",
    `Page: ${ctx.pageTitle ?? m.page} (${pageUrl})`,
    ...(ctx.offeringTitle ? [`Course: ${ctx.offeringTitle}`] : []),
  ];
  const text = `${head.join("\n")}\n\n${m.message}\n\n—\nReply to this email to answer ${m.email}. In the admin: ${inbox}\n`;
  const html =
    `<p style="color:#52525b;font-size:13px">${head.map(escapeHtml).join("<br>")}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(m.message)}</div>` +
    `<p style="color:#71717a;font-size:12px">Reply to this email to answer ${escapeHtml(m.email)}. <a href="${escapeHtml(inbox)}">Open it in the admin</a></p>`;
  return { subject, text, html };
}
