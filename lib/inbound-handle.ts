/**
 * POST /api/inbound-email (#203): Resend's `email.received` event, already checked as signed
 * (app/api/inbound-email/route.ts). The event holds metadata only, so the email's text and headers
 * are fetched with the Received emails API (GET /emails/receiving/<id>, RESEND_API_KEY). Then:
 *
 * 1. once per email id (a lease while handled, a 7-day marker once done; see claim);
 * 2. dropped without a trace in any thread: auto-replies and bounces, emails from the platform's own
 *    sending addresses or the inbound domain (loops), emails to no reply address of ours or with a token that doesn't verify;
 * 3. the conversation is loaded, and the sender checked: the From address must pass DMARC, or DKIM
 *    without failing DMARC (senderVerified),
 *    and be the asker (Help question) or the visitor (contact message) for an email that went to
 *    them, or an admin who may answer that question or message for an email that went to the team;
 * 4. the text (the plain part, else the HTML made plain) without quoted history and signature, with
 *    the site's rules: 4,000 characters, no links from students, the day's limits;
 * 5. recorded like a reply on the site (lib/reply-core.ts), marked `via: email`.
 *
 * Whatever fails 3 or 4 is never added: it is forwarded to the customer's reply-to mailbox with a
 * line saying why (at most FORWARD_DAILY_LIMIT a day per customer), priority "normal" in the daily
 * email budget (lib/email-budget.ts). A forward skipped for the budget answers 503, so Resend sends
 * the event again later (it retries for a while) rather than the email being lost. Each received
 * email is counted once, apart from the sent ones (Resend counts both toward the quota). Logs hold
 * slugs, ids, the SPF/DKIM/DMARC results and reasons only, never an address or the text.
 */
import { Redis } from "@upstash/redis";
import { redisCredentials } from "@/lib/redis-env";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { canAccessOffering, canEditOffering, offeringOpenNow } from "@/lib/authz";
import { contactAdminUrl, type ContactMessage } from "@/lib/contact";
import { canAdminActOnContact } from "@/lib/contact-access";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { recordReceivedEmail } from "@/lib/email-budget";
import { contactMessageInSource, enrollmentsWritable, questionInSource } from "@/lib/enrollment-writer";
import {
  autoReplyReason,
  displayNameOf,
  fullBody,
  isPlatformSender,
  normalizeHeaders,
  parseAddress,
  replyBody,
  tokenFromAddress,
  verifyThreadToken,
  type InboundConfig,
  type InboundKind,
  type ThreadRef,
} from "@/lib/inbound-email";
import { listOfferingSlugs, loadOffering } from "@/lib/offerings";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { cleanMessage } from "@/lib/questions";
import { cleanTeamReply, validateReply, type Reply } from "@/lib/replies";
import { studentReplyOnQuestion, teamReplyOnContact, teamReplyOnQuestion, visitorReplyOnContact } from "@/lib/reply-core";
import { listSiteSlugs, loadSite } from "@/lib/sites";
import { normalizeEmail } from "@/lib/students";
import { contactMessagesNow, questionsNow } from "@/lib/threads";
import { welcomeSender } from "@/lib/welcome-email";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** The minimum of the Redis API used here (a fake in tests). */
export type InboundStore = Pick<Redis, "get" | "set" | "del" | "incr" | "decr" | "expire">;

export const SEEN_TTL_SECONDS = 7 * 24 * 3600;
/**
 * How long one delivery holds an email while it is handled (the route's maxDuration is 60 s). A
 * delivery that dies midway (the function killed) lets go when it expires, so Resend's retry is
 * handled instead of being taken for a duplicate.
 */
export const LEASE_SECONDS = 120;
export const FORWARD_DAILY_LIMIT = 30;
export const ATTACHMENTS_NOTE = "(attachments not saved)";

let cached: { key: string; store: InboundStore } | null = null;

export function inboundStore(env: Env = process.env): InboundStore | null {
  const creds = redisCredentials(env);
  if (!creds) return null;
  const { url, token } = creds;
  if (cached?.key !== url) cached = { key: url, store: new Redis({ url, token }) };
  return cached.store;
}

/** What happened to one event; `status` is the HTTP answer (500 asks Resend to send it again). */
export type InboundOutcome = { status: 200 | 500 | 502 | 503; result: string };

export type ReceivedEmail = {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  received_for: string[];
  subject: string;
  text?: string | null;
  html?: string | null;
  headers?: unknown;
  attachments?: { content_disposition?: string | null }[];
  authentication?: { spf?: string; dkim?: string; dmarc?: string } | null;
};

const EMAIL_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);

/** The received email from Resend; null when it isn't there (404); "error" when Resend failed. */
export async function fetchReceivedEmail(id: string, apiKey: string, fetchImpl: Fetch = fetch): Promise<ReceivedEmail | null | "error"> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetchImpl(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, {
      method: "GET",
      signal: ctrl.signal,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      console.error(`[inbound] Resend answered HTTP ${res.status} for ${id}`);
      return "error";
    }
    const o = (await res.json()) as Record<string, unknown>;
    return {
      id,
      from: typeof o.from === "string" ? o.from : "",
      to: strings(o.to),
      cc: strings(o.cc),
      bcc: strings(o.bcc),
      received_for: strings(o.received_for),
      subject: typeof o.subject === "string" ? o.subject : "",
      text: typeof o.text === "string" ? o.text : null,
      html: typeof o.html === "string" ? o.html : null,
      headers: o.headers,
      attachments: Array.isArray(o.attachments) ? (o.attachments as ReceivedEmail["attachments"]) : [],
      authentication: o.authentication && typeof o.authentication === "object" ? (o.authentication as ReceivedEmail["authentication"]) : null,
    };
  } catch (e) {
    console.error(`[inbound] ${e instanceof Error ? e.name : "error"} reading ${id}`);
    return "error";
  } finally {
    clearTimeout(timer);
  }
}

// In-process fallbacks without Redis: only this server's memory, a best effort.
const doneHere = new Set<string>();
const leaseHere = new Map<string, number>();
const handledHere = new Map<string, Handled>();
const countedHere = new Set<string>();
const forwardsHere = new Map<string, number>();

/** For tests. */
export function clearInboundMemory(): void {
  doneHere.clear();
  leaseHere.clear();
  handledHere.clear();
  countedHere.clear();
  forwardsHere.clear();
}

const doneKey = (id: string) => `ap:inbound:seen:${id}`;
const leaseKey = (id: string) => `ap:inbound:lease:${id}`;
const handledKey = (id: string) => `ap:inbound:handled:${id}`;

/**
 * "done": this email was handled to the end before (a duplicate); "busy": another delivery is
 * handling it now (its lease, LEASE_SECONDS); "new": this delivery holds the lease. The done marker
 * is set only once handling finished (finish), so a delivery that dies midway never makes the next
 * one a duplicate. Without Redis (or on its error), this server's memory.
 */
async function claim(store: InboundStore | null, id: string): Promise<"new" | "busy" | "done"> {
  if (store) {
    try {
      if ((await store.get(doneKey(id))) !== null) return "done";
      return (await store.set(leaseKey(id), "1", { nx: true, ex: LEASE_SECONDS })) ? "new" : "busy";
    } catch (e) {
      console.error(`[inbound] idempotency store unavailable: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  if (doneHere.has(id)) return "done";
  const now = Date.now();
  if ((leaseHere.get(id) ?? 0) > now) return "busy";
  if (leaseHere.size > 10_000) leaseHere.clear();
  leaseHere.set(id, now + LEASE_SECONDS * 1000);
  return "new";
}

/** Lets go of the lease; when handled to the end (`done`), marks the email done for SEEN_TTL_SECONDS. */
async function finish(store: InboundStore | null, id: string, done: boolean): Promise<void> {
  if (done) {
    if (doneHere.size > 10_000) doneHere.clear();
    doneHere.add(id);
  }
  leaseHere.delete(id);
  if (!store) return;
  try {
    if (done) await store.set(doneKey(id), "1", { ex: SEEN_TTL_SECONDS });
    await store.del(leaseKey(id));
  } catch (e) {
    console.error(`[inbound] idempotency store unavailable: ${e instanceof Error ? e.message : "error"}`);
  }
}

/**
 * What was already done with an email: its reply recorded (kept whole, so a retry after a crash
 * finishes the steps after the write without writing it again), or it was forwarded. Marked right
 * after the write or the forward.
 */
export type Handled = { what: "forwarded" } | { what: "recorded"; reply: Reply };

async function markHandled(store: InboundStore | null, id: string, h: Handled): Promise<void> {
  if (handledHere.size > 10_000) handledHere.clear();
  handledHere.set(id, h);
  if (store) await store.set(handledKey(id), JSON.stringify(h), { ex: SEEN_TTL_SECONDS }).catch(() => undefined);
}

function parseHandled(v: unknown): Handled | null {
  try {
    const o = (typeof v === "string" ? JSON.parse(v) : v) as { what?: unknown; reply?: unknown } | null;
    if (o?.what === "forwarded") return { what: "forwarded" };
    if (o?.what === "recorded") return { what: "recorded", reply: validateReply(o.reply) };
  } catch {
    // Not one of ours.
  }
  return null;
}

async function handledBefore(store: InboundStore | null, id: string): Promise<Handled | null> {
  if (store) {
    try {
      const v = await store.get(handledKey(id));
      if (v !== null) return parseHandled(v);
    } catch {
      // As without Redis.
    }
  }
  return handledHere.get(id) ?? null;
}

/**
 * Counts a received email (apart from the sent ones, lib/email-budget.ts) once per email id, also when its event is
 * handled again after a retry (its own marker, kept like the seen one). Best effort.
 */
async function countReceived(store: InboundStore | null, id: string, env: Env): Promise<void> {
  let first: boolean | null = null;
  if (store) {
    try {
      first = (await store.set(`ap:inbound:counted:${id}`, "1", { nx: true, ex: SEEN_TTL_SECONDS })) !== null;
    } catch {
      first = null;
    }
  }
  if (first === null) {
    first = !countedHere.has(id);
    if (countedHere.size > 10_000) countedHere.clear();
    countedHere.add(id);
  }
  if (first) await recordReceivedEmail({ env }).catch(() => undefined);
}

/** True while the customer's forwards of today are under FORWARD_DAILY_LIMIT (counted when true). */
async function mayForward(store: InboundStore | null, customer: string, day: string): Promise<boolean> {
  const key = `ap:inbound:fwd:${customer}:${day}`;
  if (store) {
    try {
      const n = await store.incr(key);
      await store.expire(key, 2 * 24 * 3600);
      return n <= FORWARD_DAILY_LIMIT;
    } catch {
      // As without Redis.
    }
  }
  if (forwardsHere.size > 1000) forwardsHere.clear();
  const n = (forwardsHere.get(key) ?? 0) + 1;
  forwardsHere.set(key, n);
  return n <= FORWARD_DAILY_LIMIT;
}

/** Gives back the allowance mayForward took, when the forward wasn't sent (it will be tried again). */
async function releaseForward(store: InboundStore | null, customer: string, day: string): Promise<void> {
  const key = `ap:inbound:fwd:${customer}:${day}`;
  if (store) {
    try {
      // A DECR on a key that expired meanwhile would go negative: undo it.
      if ((await store.decr(key)) < 0) await store.incr(key);
      return;
    } catch {
      // As without Redis.
    }
  }
  const n = forwardsHere.get(key);
  if (n) forwardsHere.set(key, n - 1);
}

/**
 * Whether the From address is the real sender, by Resend's own checks. Its `dkim` is `pass` only when
 * the signing domain matches the From domain. Its `dmarc` is `gray` (not `pass`) for a domain that has
 * no DMARC policy or `p=none`, which many real senders use, so `gray` with a DKIM pass is enough; a
 * `fail` never is.
 */
export function senderVerified(auth: ReceivedEmail["authentication"]): boolean {
  if (!auth) return false;
  return auth.dmarc === "pass" || (auth.dkim === "pass" && auth.dmarc !== "fail");
}

/** The three results for the log: known words only, so nothing else from the email gets there. */
function verdicts(auth: ReceivedEmail["authentication"]): string {
  const word = (v: unknown) => (typeof v === "string" && /^[a-z_]{1,20}$/.test(v) ? v : "none");
  return `spf=${word(auth?.spf)} dkim=${word(auth?.dkim)} dmarc=${word(auth?.dmarc)}`;
}

const REASON_TEXT = {
  sender: "it came from an unexpected sender (only the person who wrote the message, or the course team, can answer this way)",
  unverified: "the sender's address could not be verified (the email failed DMARC, or passed neither DKIM nor DMARC)",
  missing: "the conversation was not found",
  closed: "the conversation is closed",
  access: "the sender no longer has access to the course",
  links: "it contains links, which replies from students and visitors may not have",
  long: "it is longer than 4,000 characters",
  empty: "nothing was left after removing the quoted text",
  limit: "the sender reached today's limit of replies",
  unavailable: "replies can't be recorded on this site right now",
} as const;
export type ForwardReason = keyof typeof REASON_TEXT;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The note and the email, as forwarded to the customer's reply-to mailbox. */
export function composeForward(email: Pick<ReceivedEmail, "from" | "subject">, full: string, reason: ForwardReason): { subject: string; text: string; html: string } {
  const why = `This reply was not added to the conversation on the site: ${REASON_TEXT[reason]}.`;
  const subject = `[Not added] ${email.subject || "(no subject)"}`.slice(0, 200);
  const body = full.length > 20_000 ? `${full.slice(0, 20_000)}\n[…]` : full;
  const head = `From: ${email.from}\nSubject: ${email.subject}`;
  const text = `${why}\n\n${head}\n\n${body}\n`;
  const html =
    `<p style="color:#b45309;font-size:13px">${escapeHtml(why)}</p>` +
    `<p style="color:#52525b;font-size:13px;white-space:pre-wrap">${escapeHtml(head)}</p>` +
    `<div style="white-space:pre-wrap;font-size:15px">${escapeHtml(body)}</div>`;
  return { subject, text, html };
}

/** To the admin who answered a contact message by email, when the answer couldn't be emailed on. */
export function composeUndeliveredNotice(m: Pick<ContactMessage, "email">, title: string, adminUrl: string): { subject: string; text: string; html: string } {
  const subject = `[${title}] Your reply was saved but not emailed to ${m.email}`;
  const text =
    `Your reply by email was added to the conversation, but the email to ${m.email} couldn't be sent.\n\n` +
    `Open the message in the admin and use "Email it again" under your reply: ${adminUrl}\n`;
  const html =
    `<p>Your reply by email was added to the conversation, but the email to ${escapeHtml(m.email)} couldn't be sent.</p>` +
    `<p><a href="${escapeHtml(adminUrl)}">Open the message in the admin</a> and use "Email it again" under your reply.</p>`;
  return { subject, text, html };
}

function candidates(kind: InboundKind): { scope: string; customer: string }[] {
  const slugs = kind === "question" ? listOfferingSlugs() : listSiteSlugs();
  const customerOf = kind === "question" ? customerOfOffering : customerOfSite;
  return slugs.flatMap((scope) => {
    const customer = customerOf(scope);
    return customer ? [{ scope, customer }] : [];
  });
}

/** The conversation one of the email's recipients stands for, or null. */
export function findThread(email: Pick<ReceivedEmail, "to" | "cc" | "bcc" | "received_for">, config: Pick<InboundConfig, "domain" | "tokenSecret">): ThreadRef | null {
  for (const addr of [...email.to, ...email.cc, ...email.bcc, ...email.received_for]) {
    const token = tokenFromAddress(addr, config.domain);
    if (!token) continue;
    const ref = verifyThreadToken(config.tokenSecret, token, candidates);
    if (ref) return ref;
  }
  return null;
}

export type HandleDeps = { config: InboundConfig; store: InboundStore | null; fetch?: Fetch; siteOrigin: string; env?: Env; now?: () => number };

/** How long after a question a reply from someone without deployed access waits for the deploy. */
const NEW_BUYER_GRACE_MS = 24 * 3600 * 1000;

/** One verified webhook event (parsed JSON). */
export async function handleInboundEvent(event: unknown, deps: HandleDeps): Promise<InboundOutcome> {
  const env = deps.env ?? process.env;
  const ev = event as { type?: unknown; data?: { email_id?: unknown } } | null;
  if (!ev || ev.type !== "email.received") return { status: 200, result: "ignored" };
  const id = ev.data?.email_id;
  if (typeof id !== "string" || !EMAIL_ID_RE.test(id)) return { status: 200, result: "ignored" };
  const claimed = await claim(deps.store, id);
  if (claimed === "done") return { status: 200, result: "duplicate" };
  // Another delivery is on it: Resend asks again later (if that one dies, its lease runs out).
  if (claimed === "busy") return { status: 503, result: "in progress" };
  await countReceived(deps.store, id, env);
  let outcome: InboundOutcome;
  try {
    const before = await handledBefore(deps.store, id);
    // Forwarded already: done. Recorded already: the steps after the write run again (each safe to repeat).
    outcome =
      before?.what === "forwarded"
        ? { status: 200, result: "forwarded (already, before a retry)" }
        : await processEmail(id, deps, env, (h) => markHandled(deps.store, id, h), before?.reply);
  } catch (e) {
    console.error(`[inbound] ${id}: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
    outcome = { status: 500, result: "error" };
  }
  // Done only when handled to the end; else Resend's retry is handled again.
  await finish(deps.store, id, outcome.status === 200);
  if (outcome.result !== "added") console.log(`[inbound] ${id}: ${outcome.result}`);
  return outcome;
}

async function processEmail(id: string, deps: HandleDeps, env: Env, mark: (h: Handled) => Promise<void>, existing?: Reply): Promise<InboundOutcome> {
  const { config } = deps;
  const email = await fetchReceivedEmail(id, config.apiKey, deps.fetch);
  if (email === "error") return { status: 502, result: "fetch failed" };
  // Not there (yet): asked again later; Resend stops retrying after a while.
  if (!email) return { status: 502, result: "email not found" };
  const headers = normalizeHeaders(email.headers);
  const from = parseAddress(email.from) ?? parseAddress(headers.from?.[0]);
  if (!from) return { status: 200, result: "dropped: no sender" };
  const auto = autoReplyReason(headers, email.subject, from);
  if (auto) return { status: 200, result: `dropped: auto (${auto})` };

  const ref = findThread(email, config);
  // Loop protection: our own senders and the inbound domain only, not everyone on the sending domain.
  if (isPlatformSender(from, config.domain, env)) return { status: 200, result: "dropped: own sender" };
  if (!ref) return { status: 200, result: "dropped: no thread" };

  // The text is read only when needed: an email forwarded as unverified is not split into reply and quote.
  let full: string | undefined;
  const forward = async (reason: ForwardReason): Promise<InboundOutcome> => {
    const day = new Date().toISOString().slice(0, 10);
    if (!(await mayForward(deps.store, ref.customer, day))) return { status: 200, result: `dropped: ${reason}, forward limit` };
    const mail = composeForward({ from, subject: email.subject }, (full ??= fullBody(email)), reason);
    const sent = await sendQuestionEmail(ref.customer, { ...mail, to: [fallbackRecipient(ref.customer, env)], replyTo: from }, { env, fetch: deps.fetch, priority: "normal", idempotencyKey: `inbound-forward:${id}` });
    if (sent === "skipped-budget") {
      // Over today's email budget: Resend retries the event later; this try isn't counted.
      await releaseForward(deps.store, ref.customer, day);
      return { status: 503, result: `forward skipped for the email budget: ${reason}` };
    }
    if (sent === "failed") {
      // Not lost: Resend sends the webhook again, and this try doesn't count against the day's forwards.
      await releaseForward(deps.store, ref.customer, day);
      return { status: 502, result: `forward failed: ${reason}` };
    }
    await mark({ what: "forwarded" });
    return { status: 200, result: `forwarded: ${reason} (${sent})` };
  };

  console.log(`[inbound] ${id}: ${verdicts(email.authentication)}`);
  if (!senderVerified(email.authentication)) return forward("unverified");
  if (!enrollmentsWritable(ref.customer)) return forward("unavailable");

  const body = replyBody(email);
  full = body.full;
  const { reply } = body;
  const attachments = (email.attachments ?? []).filter((a) => a?.content_disposition !== "inline").length;
  const raw = attachments && reply ? `${reply}\n\n${ATTACHMENTS_NOTE}` : reply;
  // The name in the From line, kept with a student's or visitor's reply as they wrote it.
  const fromHeader = headers.from?.[0];
  const name = displayNameOf(email.from) ?? (parseAddress(fromHeader) === from ? displayNameOf(fromHeader) : undefined);
  const after: AfterWrite = { ...(name ? { name } : {}), onRecorded: (r) => mark({ what: "recorded", reply: r }), ...(existing ? { existing } : {}) };
  const result = ref.kind === "question" ? await onQuestion(ref, from, raw, deps, after) : await onContact(ref, from, raw, deps, env, after, { emailId: id });
  if (result === "added") return { status: 200, result: existing ? "added (finished after a retry)" : "added" };
  // Recorded by an earlier try: never forwarded now, whatever changed since.
  if (existing) return result === "retry" ? { status: 500, result: "not finished" } : { status: 200, result: `added (earlier try; now ${result})` };
  if (result === "retry") return { status: 500, result: "not recorded" };
  return forward(result);
}

/**
 * A conversation not in the deployed copy or Redis, read from the users source; "error" when the
 * source can't be read (then the webhook is tried again rather than the reply forwarded).
 */
async function inSource<T>(read: () => Promise<T | null>): Promise<T | null | "error"> {
  try {
    return await read();
  } catch (e) {
    console.error(`[inbound] users source not read: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
    return "error";
  }
}

/** For the reply-core calls: the sender's name; mark the email handled right after the write; an earlier try's reply. */
type AfterWrite = { name?: string; onRecorded: (reply: Reply) => Promise<void>; existing?: Reply };
type Ctx = { emailId: string };

async function onQuestion(ref: ThreadRef, from: string, raw: string, deps: HandleDeps, after: AfterWrite): Promise<"added" | "retry" | ForwardReason> {
  let q: Awaited<ReturnType<typeof questionsNow>>[number] | undefined = (await questionsNow(ref.customer, ref.scope)).find((x) => x.id === ref.id);
  if (!q) {
    // Maybe asked after the last deploy, with no Redis copy: look in the users source itself.
    const found = await inSource(() => questionInSource(ref.customer, ref.scope, ref.id));
    if (found === "error") return "retry";
    if (!found) return "missing";
    q = { ...found, status: "new" };
  }
  let offering;
  try {
    offering = loadOffering(ref.scope);
  } catch {
    return "missing";
  }
  if (ref.audience === "team") {
    if (!canAdminMutateOffering(from, ref.scope)) return "sender";
    const cleaned = cleanTeamReply(raw);
    if ("error" in cleaned) return cleaned.error;
    const r = await teamReplyOnQuestion({ customer: ref.customer, offering: { slug: ref.scope, title: offering.title }, question: q, by: from, message: cleaned.message, siteOrigin: deps.siteOrigin, via: "email", ...after });
    return r === "error" ? "retry" : "added";
  }
  if (normalizeEmail(q.email) !== from) return "sender";
  // Like the Help page: only while they may open the course (its team always may).
  if (!canEditOffering(from, ref.scope) && !(offeringOpenNow(ref.scope) && canAccessOffering(from, ref.scope))) {
    // A new buyer may ask on the Help page before their enrollment is deployed (the post-payment
    // grant is a browser cookie, which an email doesn't carry). For a recent question, wait for the
    // deploy: a retryable answer makes Resend deliver it again later.
    const askedAgo = (deps.now?.() ?? Date.now()) - Date.parse(q.at);
    if (offeringOpenNow(ref.scope) && askedAgo >= 0 && askedAgo < NEW_BUYER_GRACE_MS) return "retry";
    return "access";
  }
  if (q.status === "closed") return "closed";
  const cleaned = cleanMessage(raw);
  if ("error" in cleaned) return cleaned.error;
  const r = await studentReplyOnQuestion({ customer: ref.customer, offering: { slug: ref.scope, title: offering.title, help: offering.help }, question: q, email: from, message: cleaned.message, siteOrigin: deps.siteOrigin, via: "email", ...after });
  return r === "ok" ? "added" : r === "limit" ? "limit" : "retry";
}

async function onContact(ref: ThreadRef, from: string, raw: string, deps: HandleDeps, env: Env, after: AfterWrite, ctx: Ctx): Promise<"added" | "retry" | ForwardReason> {
  let m: Awaited<ReturnType<typeof contactMessagesNow>>[number] | undefined = (await contactMessagesNow(ref.customer, { site: ref.scope })).find((x) => x.id === ref.id);
  if (!m) {
    const found = await inSource(() => contactMessageInSource(ref.customer, ref.scope, ref.id));
    if (found === "error") return "retry";
    if (!found) return "missing";
    m = { ...found, status: "new" };
  }
  let title: string;
  let help;
  try {
    const offering = m.offering ? loadOffering(m.offering) : undefined;
    help = offering?.help;
    title = offering ? offering.title : loadSite(ref.scope).title;
  } catch {
    return "missing";
  }
  if (ref.audience === "team") {
    if (!canAdminActOnContact(from, ref.scope, m.offering, m)) return "sender";
    const cleaned = cleanTeamReply(raw);
    if ("error" in cleaned) return cleaned.error;
    const r = await teamReplyOnContact({ customer: ref.customer, site: ref.scope, message: m, title, by: from, text: cleaned.message, via: "email", ...after });
    if (r === "error") return "retry";
    // Recorded, but the visitor's email didn't go (Resend failed, or the day's budget): retrying would
    // record it twice, so the admin who wrote it is told, and "Email it again" in the admin sends it.
    if (r === "unsent") {
      const notice = composeUndeliveredNotice(m, title, contactAdminUrl(deps.siteOrigin, m));
      const told = await sendQuestionEmail(ref.customer, { ...notice, to: [from], replyTo: welcomeSender(ref.customer, env).replyTo }, { env, fetch: deps.fetch, priority: "normal", idempotencyKey: `inbound-undelivered:${ctx.emailId}` });
      console.error(`[inbound] ${ref.scope}: reply on ${m.id} recorded, the visitor's email not sent; the replier told (${told})`);
    }
    return "added";
  }
  if (normalizeEmail(m.email) !== from) return "sender";
  if (m.status === "closed") return "closed";
  const cleaned = cleanMessage(raw);
  if ("error" in cleaned) return cleaned.error;
  const r = await visitorReplyOnContact({
    customer: ref.customer,
    site: ref.scope,
    message: m,
    ...(m.offering ? { offering: { slug: m.offering, help } } : {}),
    title,
    text: cleaned.message,
    siteOrigin: deps.siteOrigin,
    via: "email",
    ...after,
  });
  return r === "ok" ? "added" : r === "limit" ? "limit" : "retry";
}
