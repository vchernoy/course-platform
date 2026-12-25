/**
 * "Ask a question" from the course's Help page (#98). A question is one YAML file in the customer's
 * private users source (the enrollments source in sources.yaml), never in the public repo:
 *
 *   config/questions/<offering>/<yyyy-mm>/<id>.yaml           the question
 *   config/question-status/<offering>/<id>/<ms>.yaml          each status change (new/answered/closed)
 *
 * Both are written once and never overwritten. The id is `<yyyymmdd>-<sha256(email)[0..12]>-<n>`, n
 * from 1 to DAILY_LIMIT: the first free n is taken, so the daily limit holds without reading
 * anything first, even across servers. No email in any path or commit message.
 */
import { createHash } from "node:crypto";
import yaml from "yaml";
import { assignmentGrantsOfferingSlug, canAdminAccessOfferingFromConfig, type AdminsConfig } from "@/lib/admins";
import { cleanName } from "@/lib/account-name";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import { isQuestionTopic, TOPIC_LABEL, type HelpRouting, type QuestionTopic } from "@/lib/help-routing";

export { QUESTION_TOPICS, TOPIC_LABEL, isQuestionTopic, type HelpRouting, type QuestionTopic } from "@/lib/help-routing";

export const QUESTION_STATUSES = ["new", "answered", "closed"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const MAX_MESSAGE = 4000;
export const DAILY_LIMIT = 10;
export const QUESTIONS_DIR = "config/questions";
export const QUESTION_STATUS_DIR = "config/question-status";

export type Question = {
  id: string;
  offering: string;
  topic: QuestionTopic;
  /** The lesson or page it is about (a slug of the offering), when the student picked one. */
  page?: string;
  email: string;
  /** The name on the asker's account then, if it had one. */
  name?: string;
  message: string;
  /** ISO time it was asked. */
  at: string;
};

export type QuestionStatusEvent = { id: string; offering: string; status: QuestionStatus; at: string; by: string };

const ID_RE = /^\d{8}-[0-9a-f]{12}-(?:[1-9]|10)$/;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export function isQuestionStatus(v: unknown): v is QuestionStatus {
  return typeof v === "string" && (QUESTION_STATUSES as readonly string[]).includes(v);
}

export function isQuestionId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

/** The id for the n-th question of this person on this (UTC) day. */
export function questionId(email: string, atIso: string, n: number): string {
  const day = atIso.slice(0, 10).replace(/-/g, "");
  const hash = createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 12);
  return `${day}-${hash}-${n}`;
}

/**
 * The message as stored and sent, or an error to show the student. Plain text only; no links in v1
 * (they invite spam and phishing to the team's inbox).
 */
export function cleanMessage(raw: unknown): { message: string } | { error: "empty" | "long" | "links" } {
  if (typeof raw !== "string") return { error: "empty" };
  const message = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!message) return { error: "empty" };
  if (message.length > MAX_MESSAGE) return { error: "long" };
  if (/https?:\/\/|www\.|\]\(/i.test(message)) return { error: "links" };
  return { message };
}

export function questionPath(q: Pick<Question, "offering" | "id" | "at">): string {
  return `${QUESTIONS_DIR}/${q.offering}/${q.at.slice(0, 7)}/${q.id}.yaml`;
}

export function questionStatusPath(e: Pick<QuestionStatusEvent, "offering" | "id" | "at">): string {
  return `${QUESTION_STATUS_DIR}/${e.offering}/${e.id}/${Date.parse(e.at)}.yaml`;
}

export function validateQuestion(raw: unknown): Question {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("question must be a mapping");
  const o = raw as Record<string, unknown>;
  if (!isQuestionId(o.id)) throw new Error("bad question id");
  if (typeof o.offering !== "string" || !isSafeSlug(o.offering)) throw new Error("bad offering");
  if (!isQuestionTopic(o.topic)) throw new Error("bad topic");
  if (o.page !== undefined && (typeof o.page !== "string" || !isSafeSlug(o.page))) throw new Error("bad page");
  if (typeof o.email !== "string" || !EMAIL_RE.test(o.email)) throw new Error("bad email");
  if (typeof o.message !== "string" || !o.message.trim() || o.message.length > MAX_MESSAGE) throw new Error("bad message");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  // An unusable name is left out; the question stays.
  const name = cleanName(o.name);
  return { id: o.id, offering: o.offering, topic: o.topic, ...(o.page ? { page: o.page as string } : {}), email: o.email, ...(name ? { name } : {}), message: o.message, at: o.at };
}

export function validateQuestionStatus(raw: unknown): QuestionStatusEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("status must be a mapping");
  const o = raw as Record<string, unknown>;
  if (!isQuestionId(o.id)) throw new Error("bad question id");
  if (typeof o.offering !== "string" || !isSafeSlug(o.offering)) throw new Error("bad offering");
  if (!isQuestionStatus(o.status)) throw new Error("bad status");
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) throw new Error("bad time");
  if (typeof o.by !== "string" || !o.by) throw new Error("bad author");
  return { id: o.id, offering: o.offering, status: o.status, at: o.at, by: o.by };
}

export function serializeQuestion(q: Question): string {
  validateQuestion(q);
  return "# A student's question from the course Help page. Written once by the platform.\n" + yaml.stringify(q, { lineWidth: 0 });
}

export function serializeQuestionStatus(e: QuestionStatusEvent): string {
  validateQuestionStatus(e);
  return yaml.stringify(e, { lineWidth: 0 });
}

export type QuestionWithStatus = Question & { status: QuestionStatus; statusAt?: string; statusBy?: string };

/** Questions with their latest status (by time), newest question first. */
export function foldQuestions(questions: readonly Question[], events: readonly QuestionStatusEvent[]): QuestionWithStatus[] {
  const latest = new Map<string, QuestionStatusEvent>();
  for (const e of events) {
    const key = `${e.offering}/${e.id}`;
    const prev = latest.get(key);
    if (!prev || Date.parse(e.at) >= Date.parse(prev.at)) latest.set(key, e);
  }
  const seen = new Set<string>();
  const out: QuestionWithStatus[] = [];
  for (const q of questions) {
    const key = `${q.offering}/${q.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const e = latest.get(key);
    out.push(e ? { ...q, status: e.status, statusAt: e.at, statusBy: e.by } : { ...q, status: "new" });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id));
}

/**
 * Who gets a question: the routing for its topic (default: the owners), resolved against
 * admins.yaml. Emails must belong to an admin of this offering, so a typo can't send students'
 * questions to a stranger. Empty when nobody matches (the caller falls back to the support address).
 */
export function helpRecipients(routing: HelpRouting | undefined, admins: AdminsConfig, offeringSlug: string, topic: QuestionTopic): string[] {
  const wanted = routing?.[topic] ?? ["owner"];
  const out = new Set<string>();
  const withRole = (role: "owner" | "editor") =>
    admins.admins.filter((a) => a.assignments.some((x) => x.role === role && assignmentGrantsOfferingSlug(x, offeringSlug))).map((a) => normalizeEmail(a.email));
  for (const w of wanted) {
    if (w === "owner") withRole("owner").forEach((e) => out.add(e));
    else if (w === "editors") withRole("editor").forEach((e) => out.add(e));
    else if (canAdminAccessOfferingFromConfig(admins, w, offeringSlug)) out.add(normalizeEmail(w));
  }
  return [...out].sort();
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The email to the team. Reply-to is the student, so answering is just "Reply". Holds only this
 * question: no other students' data.
 */
export function composeQuestionEmail(
  q: Question,
  ctx: { offeringTitle: string; pageTitle?: string; siteOrigin: string; asker: string }
): { subject: string; text: string; html: string } {
  const firstLine = q.message.split("\n")[0]!.slice(0, 60);
  const subject = `[${ctx.offeringTitle}] ${TOPIC_LABEL[q.topic].replace(/ \(.*\)$/, "")}: ${firstLine}${q.message.length > firstLine.length ? "…" : ""}`;
  const inbox = `${ctx.siteOrigin}/admin/offerings/${q.offering}/questions`;
  const about = q.page ? `${ctx.siteOrigin}/offerings/${q.offering}/${q.page}` : undefined;
  const head = [
    `From: ${ctx.asker}`,
    `Topic: ${TOPIC_LABEL[q.topic]}`,
    ...(about ? [`About: ${ctx.pageTitle ?? q.page} (${about})`] : []),
  ];
  const text = `${head.join("\n")}\n\n${q.message}\n\n—\nReply to this email to answer ${q.email}. All questions: ${inbox}\n`;
  const html =
    `<p style="color:#52525b;font-size:13px">${head.map(escapeHtml).join("<br>")}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(q.message)}</div>` +
    `<p style="color:#71717a;font-size:12px">Reply to this email to answer ${escapeHtml(q.email)}. <a href="${escapeHtml(inbox)}">All questions</a></p>`;
  return { subject, text, html };
}
