/**
 * Replies by email (#203): emails tied to a conversation (a Help question or a site contact message)
 * get `Reply-To: reply+<token>@<INBOUND_EMAIL_DOMAIN>`, and Resend inbound posts what comes back to
 * POST /api/inbound-email (lib/inbound-handle.ts), which adds it to that conversation like a reply on
 * the site. Pure: no I/O here.
 *
 *   INBOUND_EMAIL_DOMAIN   the receiving domain, e.g. in.activepress.app or <id>.resend.app
 *   RESEND_WEBHOOK_SECRET  the webhook's signing secret (whsec_…)
 *
 * Both, plus RESEND_API_KEY (to read the email's text) and the server secret the referral
 * signatures use (REFERRAL_SECRET, else the Clerk secret key), are needed; without any of them
 * nothing changes: Reply-To stays the customer's mailbox.
 *
 * The token (lowercase base32, 36 characters) packs the conversation and an HMAC over it:
 *
 *   byte 0      version (2 bits) | kind (1: contact) | audience (1: team) | n of the thread id (4 bits)
 *   bytes 1-2   the thread id's day, as days since 1970-01-01
 *   bytes 3-8   the 12 hex digits of the thread id
 *   bytes 9-11  sha256("<kind>:<scope>")[0..3]: picks the offering or site among the slugs
 *   bytes 12-21 HMAC-SHA256(secret, "<customer>|<kind>|<scope>|<id>|<audience>")[0..10]
 *
 * So a token holds no email and no slug, can't be made up or changed, and is checked again against
 * the scope's customer. The local part `reply+<token>` is 42 characters (64 at most).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cleanName } from "@/lib/account-name";
import { isStrictEmail } from "@/lib/email-address";
import { PLATFORM_DOMAIN } from "@/lib/brand";
import { isQuestionId } from "@/lib/questions";
import { referralSecret } from "@/lib/referral-attribution";
import { isSafeSlug } from "@/lib/slug";

type Env = Record<string, string | undefined>;

export type InboundKind = "question" | "contact";
/** Who the email went to, so who may answer it: the asker or visitor ("student"), or the team. */
export type InboundAudience = "student" | "team";
export type ThreadRef = { customer: string; kind: InboundKind; scope: string; id: string; audience: InboundAudience };

export type InboundConfig = { domain: string; webhookSecret: string; tokenSecret: string; apiKey: string };

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Everything replies by email need, or null (then nothing changes anywhere). */
export function inboundConfig(env: Env = process.env): InboundConfig | null {
  const domain = env.INBOUND_EMAIL_DOMAIN?.trim().toLowerCase();
  const webhookSecret = env.RESEND_WEBHOOK_SECRET?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  const secret = referralSecret(env);
  if (!domain || !DOMAIN_RE.test(domain) || !webhookSecret || !apiKey || !secret) return null;
  return { domain, webhookSecret, apiKey, tokenSecret: `course-platform inbound reply v1:${secret}` };
}

// ---------------------------------------------------------------------------------------------
// Tokens

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN_BYTES = 22;
export const TOKEN_LENGTH = Math.ceil((TOKEN_BYTES * 8) / 5); // 36
const VERSION = 1;
const DAY_MS = 86_400_000;

function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Uint8Array | null {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(bytes);
}

export function scopeHash(kind: InboundKind, scope: string): Buffer {
  return createHash("sha256").update(`${kind}:${scope}`).digest().subarray(0, 3);
}

function tokenMac(secret: string, ref: ThreadRef): Buffer {
  return createHmac("sha256", secret).update(`${ref.customer}|${ref.kind}|${ref.scope}|${ref.id}|${ref.audience}`).digest().subarray(0, 10);
}

/** The token for one conversation and audience. Throws on a bad id or slug. */
export function signThreadToken(secret: string, ref: ThreadRef): string {
  if (!isQuestionId(ref.id) || !isSafeSlug(ref.scope) || !ref.customer) throw new Error("bad thread");
  const [day, hex, n] = ref.id.split("-") as [string, string, string];
  const days = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8))) / DAY_MS;
  if (!Number.isInteger(days) || days < 0 || days > 0xffff) throw new Error("bad thread day");
  const bytes = Buffer.alloc(TOKEN_BYTES);
  bytes[0] = (VERSION << 6) | (ref.kind === "contact" ? 32 : 0) | (ref.audience === "team" ? 16 : 0) | Number(n);
  bytes.writeUInt16BE(days, 1);
  Buffer.from(hex, "hex").copy(bytes, 3);
  scopeHash(ref.kind, ref.scope).copy(bytes, 9);
  tokenMac(secret, ref).copy(bytes, 12);
  return base32(bytes);
}

/**
 * The conversation a token stands for, or null when it isn't one of ours. `candidates` lists the
 * offerings (kind question) or sites (kind contact) with their customer; the slug is found by its
 * hash and then must pass the HMAC with its own customer.
 */
export function verifyThreadToken(
  secret: string,
  token: string,
  candidates: (kind: InboundKind) => readonly { scope: string; customer: string }[]
): ThreadRef | null {
  const t = token.toLowerCase();
  if (t.length !== TOKEN_LENGTH) return null;
  const bytes = unbase32(t);
  if (!bytes || bytes.length !== TOKEN_BYTES || base32(bytes) !== t) return null;
  const b = Buffer.from(bytes);
  if (b[0]! >> 6 !== VERSION) return null;
  const kind: InboundKind = b[0]! & 32 ? "contact" : "question";
  const audience: InboundAudience = b[0]! & 16 ? "team" : "student";
  const n = b[0]! & 15;
  if (n < 1 || n > 10) return null;
  const day = new Date(b.readUInt16BE(1) * DAY_MS).toISOString().slice(0, 10).replace(/-/g, "");
  const id = `${day}-${b.subarray(3, 9).toString("hex")}-${n}`;
  if (!isQuestionId(id)) return null;
  const hash = b.subarray(9, 12);
  const mac = b.subarray(12, 22);
  for (const c of candidates(kind)) {
    if (!isSafeSlug(c.scope) || !scopeHash(kind, c.scope).equals(hash)) continue;
    const ref: ThreadRef = { customer: c.customer, kind, scope: c.scope, id, audience };
    if (timingSafeEqual(tokenMac(secret, ref), mac)) return ref;
  }
  return null;
}

/** `reply+<token>@<domain>`. */
export function threadAddress(config: Pick<InboundConfig, "domain" | "tokenSecret">, ref: ThreadRef): string {
  return `reply+${signThreadToken(config.tokenSecret, ref)}@${config.domain}`;
}

/**
 * The Reply-To of an email about one conversation: its own address when replies by email are set
 * up, else `fallback` (what it was before). Never throws: a bad id falls back too.
 */
export function threadReplyTo(ref: ThreadRef, fallback: string, env: Env = process.env): string {
  const config = inboundConfig(env);
  if (!config) return fallback;
  try {
    return threadAddress(config, ref);
  } catch {
    return fallback;
  }
}

/** The token in one of our reply addresses (`reply+<token>@<domain>`, any case), or null. */
export function tokenFromAddress(address: string, domain: string): string | null {
  const a = parseAddress(address);
  if (!a) return null;
  const at = a.lastIndexOf("@");
  if (a.slice(at + 1) !== domain.toLowerCase()) return null;
  const m = /^reply\+([a-z2-7]+)$/.exec(a.slice(0, at));
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------------------------
// Webhook signature (Svix: svix-id, svix-timestamp, svix-signature)

export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/**
 * True when the request is signed with the webhook's secret: HMAC-SHA256 (key: the base64 after
 * `whsec_`) over `<id>.<timestamp>.<body>`, base64, one of the space-separated `v1,<sig>` entries,
 * and the timestamp within 5 minutes of now (replays of old requests are refused).
 */
export function verifyWebhookSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  for (const part of signature.split(" ")) {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) continue;
    const given = Buffer.from(sig, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Addresses and headers

/**
 * One address from `addr`, `Name <addr>` or `"Name" <addr>`, lowercased, or null unless it is a
 * strict single address (lib/email-address.ts).
 */
export function parseAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length > 512) return null;
  const angle = /<([^<>]*)>\s*$/.exec(s);
  const addr = (angle ? angle[1]! : s).trim().toLowerCase();
  return isStrictEmail(addr) ? addr : null;
}

/** One RFC 2047 encoded word (`=?utf-8?B?…?=`), as mail programs write names that aren't plain ASCII. */
const ENCODED_WORD = /=\?([\w-]{1,40})(?:\*[\w-]{1,20})?\?([bq])\?([^?\s]{0,400})\?=/gi;

function decodeWords(s: string): string {
  // The space between two encoded words isn't part of the text.
  return s.replace(/(\?=)\s+(?==\?)/g, "$1").replace(ENCODED_WORD, (all, charset: string, kind: string, data: string) => {
    try {
      const bytes =
        kind.toLowerCase() === "b"
          ? Buffer.from(data, "base64")
          : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return all;
    }
  });
}

/**
 * The display name of `Name <addr>` or `"Name" <addr>`, or undefined. Whatever the sender's mail
 * program says, so only a label (cleanName): the sender is known by the address alone.
 */
export function displayNameOf(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 512) return undefined;
  const m = /^([^<>]*)<[^<>]*>\s*$/.exec(raw);
  if (!m) return undefined;
  const text = m[1]!.trim();
  const quoted = /^"([\s\S]*)"$/.exec(text);
  const name = cleanName(decodeWords(quoted ? quoted[1]!.replace(/\\([\s\S])/g, "$1") : text));
  // Still encoded (an unknown charset, a broken word): not a name anyone can read.
  return name?.includes("=?") ? undefined : name;
}

export type HeaderMap = Record<string, string[]>;

/** Header names lowercased; each value a list (a header may repeat). */
export function normalizeHeaders(raw: unknown): HeaderMap {
  const out: HeaderMap = {};
  if (!raw || typeof raw !== "object") return out;
  if (Array.isArray(raw)) {
    // [{ name, value }] form, in case the API answers that way.
    for (const h of raw) {
      if (h && typeof h === "object" && typeof (h as { name?: unknown }).name === "string") {
        const v = (h as { value?: unknown }).value;
        (out[(h as { name: string }).name.toLowerCase()] ??= []).push(...(Array.isArray(v) ? v.map(String) : [String(v ?? "")]));
      }
    }
    return out;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    (out[k.toLowerCase()] ??= []).push(...(Array.isArray(v) ? v.map(String) : [String(v ?? "")]));
  }
  return out;
}

// Only at the start of the subject ("Automatic reply: …", "Out of Office: …", "Undeliverable: …"):
// a person's "Re: … out of office …" keeps the phrase further in, from the conversation's subject.
const AUTO_SUBJECT_RE =
  /^\s*(?:\[[^\]]*\]\s*)?(?:out of (?:the )?office|auto(?:matic)?[- ]?(?:reply|response|antwort)|autoreply|vacation (?:reply|response)|away from (?:the )?office|delivery status notification|undeliverable|mail delivery (?:failed|failure)|abwesenheitsnotiz|réponse automatique|respuesta automática)\b/i;
const AUTO_SUBJECT_RU_RE = /^\s*(?:\[[^\]]*\]\s*)?(?:автоответ|автоматический ответ|вне офиса|в отпуске)/i;
const AUTO_SENDER_RE = /^(?:mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)(?:[+-].*)?@/i;

/**
 * Why an email is machine-made (an out-of-office, a bounce, a list), or null for a person's email.
 * Such emails are dropped without a reply or a forward, so two robots can't answer each other.
 */
export function autoReplyReason(headers: HeaderMap, subject: string, from: string): string | null {
  const first = (name: string) => headers[name]?.[0]?.trim().toLowerCase();
  const auto = first("auto-submitted");
  if (auto && auto !== "no") return "auto-submitted";
  const precedence = first("precedence");
  if (precedence && ["bulk", "junk", "list", "auto_reply", "auto-reply"].includes(precedence)) return "precedence";
  if (headers["x-autoreply"] || headers["x-autorespond"] || headers["x-autoresponder"]) return "x-autoreply";
  if (headers["list-id"] || headers["list-unsubscribe"]) return "list";
  // An explicit "Auto-Submitted: no" says a person wrote it, whatever the subject.
  if (auto !== "no" && (AUTO_SUBJECT_RE.test(subject) || AUTO_SUBJECT_RU_RE.test(subject))) return "subject";
  if (AUTO_SENDER_RE.test(from)) return "sender";
  return null;
}

/** The domain of an address or `Name <address>`, lowercased, or null. */
export function addressDomain(raw: string): string | null {
  const m = /@([^@<>\s]+?)>?\s*$/.exec(raw.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * The addresses the platform itself sends from: every `EMAIL_FROM_<CUSTOMER>` (lib/welcome-email.ts),
 * the default sender hello@<platform domain>, and the alerts sender (`ALERTS_EMAIL_FROM`, default
 * alerts@<platform domain>, lib/alerts.ts). Lowercased.
 */
export function platformSenderAddresses(env: Env = process.env): Set<string> {
  const out = new Set<string>([`hello@${PLATFORM_DOMAIN}`, `alerts@${PLATFORM_DOMAIN}`]);
  for (const [k, v] of Object.entries(env)) {
    if (!v || !(k.startsWith("EMAIL_FROM_") || k === "ALERTS_EMAIL_FROM")) continue;
    const a = parseAddress(v);
    if (a) out.add(a);
  }
  return out;
}

/**
 * Loop protection: true for an email from one of the platform's own sending addresses, or from any
 * address on the inbound domain (reply+ addresses included). Not the whole sending domain: a
 * customer may send from its own domain (EMAIL_FROM_ACME=hello@acme.example) while its team and
 * students write from other mailboxes there. Machine-made emails are caught by autoReplyReason.
 */
export function isPlatformSender(from: string, inboundDomain: string, env: Env = process.env): boolean {
  const a = parseAddress(from);
  if (!a) return false;
  const d = a.slice(a.lastIndexOf("@") + 1);
  const inbound = inboundDomain.toLowerCase();
  return d === inbound || d.endsWith(`.${inbound}`) || platformSenderAddresses(env).has(a);
}

// ---------------------------------------------------------------------------------------------
// Body: plain text, without quoted history or signature

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** The longest body (characters) of one email that is parsed; the rest is ignored. */
export const MAX_BODY_CHARS = 64 * 1024;

/** `s` cut to MAX_BODY_CHARS, not in the middle of a surrogate pair. */
function capBody(s: string): string {
  if (s.length <= MAX_BODY_CHARS) return s;
  const code = s.charCodeAt(MAX_BODY_CHARS - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? MAX_BODY_CHARS - 1 : MAX_BODY_CHARS);
}

/** `s` without its `<!-- … -->` comments (an unterminated one stays). One pass. */
function stripComments(s: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const start = s.indexOf("<!--", pos);
    if (start < 0) break;
    const end = s.indexOf("-->", start + 4);
    if (end < 0) break; // No later comment can end either.
    out += s.slice(pos, start);
    pos = end + 3;
  }
  return out + s.slice(pos);
}

const RAW_TEXT_OPEN_RE = /<(head|style|script|title)(?![a-z0-9_])/gi;

/** `s` without `<head>`, `<style>`, `<script>` and `<title>` elements, content included. One pass per tag name. */
function stripRawTextElements(s: string): string {
  const closers = new Map<string, { re: RegExp; none: boolean }>();
  let out = "";
  let copied = 0; // `s` is in `out` up to here.
  let scan = 0;
  let gt = -2; // The first ">" at or after the last place looked from; -1: none left.
  for (;;) {
    RAW_TEXT_OPEN_RE.lastIndex = scan;
    const m = RAW_TEXT_OPEN_RE.exec(s);
    if (!m) break;
    const from = m.index + m[0].length;
    if (gt !== -1 && gt < from) gt = s.indexOf(">", from);
    if (gt < 0) break; // No tag can end any more.
    const name = m[1]!.toLowerCase();
    let closer = closers.get(name);
    if (!closer) closers.set(name, (closer = { re: new RegExp(`<\\/${name}\\s*>`, "gi"), none: false }));
    scan = from;
    if (closer.none) continue;
    closer.re.lastIndex = gt + 1;
    const end = closer.re.exec(s);
    if (!end) {
      closer.none = true; // Nothing closes it from here on, nor any later one of this name.
      continue;
    }
    out += s.slice(copied, m.index);
    copied = scan = end.index + end[0].length;
  }
  return out + s.slice(copied);
}

const OUTLOOK_DIV_RE = /<div/gi;
const OUTLOOK_ID_RE = /id=["']?(?:divRplyFwdMsg|appendonsend)/i;

/** `s` up to Outlook's reply header block (a div with that id), everything from it on dropped. */
function cutOutlookReply(s: string): string {
  let pos = 0;
  for (;;) {
    OUTLOOK_DIV_RE.lastIndex = pos;
    const m = OUTLOOK_DIV_RE.exec(s);
    if (!m) return s;
    const from = m.index + 4;
    // The id must be inside this tag; a following `<div` before the same ">" has less of it to look in.
    const gt = s.indexOf(">", from);
    const end = gt < 0 ? s.length : gt;
    if (OUTLOOK_ID_RE.test(s.slice(from, end))) return s.slice(0, m.index);
    if (gt < 0) return s;
    pos = gt + 1;
  }
}

const TAG_RE = /<(\/?)([a-z][a-z0-9]*)(?![a-z0-9_])/iy;

/**
 * A simple text version of an HTML email: blocks and `<br>` become line breaks, quoted parts
 * (`<blockquote>`, Gmail's `gmail_quote`, Outlook's divRplyFwdMsg and what follows it) are dropped,
 * other tags removed, entities decoded. A link keeps its destination: `<a href="URL">label</a>`
 * becomes `label (URL)` (only http(s) and mailto; just `URL` when the label is the address).
 * Linear in the size of the HTML (it is cut to MAX_BODY_CHARS first).
 */
export function htmlToText(html: string): string {
  const s = cutOutlookReply(stripRawTextElements(stripComments(capBody(html))));
  let out = "";
  let depth = 0;
  const quoteStack: boolean[] = [];
  // Open links: their destination and where their label starts in `out`.
  const links: { href: string | null; start: number }[] = [];
  let pos = 0;
  let gt = -2; // The first ">" at or after the last place looked from; -1: none left.
  while (pos < s.length) {
    let tok: string;
    let tag: string | undefined;
    let closing = false;
    if (s.charCodeAt(pos) !== 60 /* < */) {
      const next = s.indexOf("<", pos);
      tok = s.slice(pos, next < 0 ? s.length : next);
    } else {
      if (gt !== -1 && gt < pos + 1) gt = s.indexOf(">", pos + 1);
      TAG_RE.lastIndex = pos;
      const m = gt >= 0 ? TAG_RE.exec(s) : null;
      if (m) {
        tok = s.slice(pos, gt + 1);
        tag = m[2]!.toLowerCase();
        closing = m[1] === "/";
      } else {
        tok = "<";
      }
    }
    pos += tok.length;
    if (!tag) {
      if (depth === 0) out += tok.replace(/\s+/g, " ");
      continue;
    }
    if (tag === "blockquote") {
      depth = closing ? Math.max(0, depth - 1) : depth + 1;
      continue;
    }
    if (tag === "div") {
      // Each open div remembers whether it is a quote (Gmail's gmail_quote), so its own close ends it.
      if (!closing) {
        const isQuote = /class=["'][^"']*gmail_quote/i.test(tok);
        quoteStack.push(isQuote);
        if (isQuote) depth++;
      } else if (quoteStack.pop()) depth = Math.max(0, depth - 1);
    }
    if (depth > 0) continue;
    if (tag === "a") {
      if (!closing) {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tok);
        const url = href ? decodeEntities(href[1] ?? href[2] ?? href[3] ?? "").trim() : "";
        links.push({ href: /^(?:https?:\/\/|mailto:)\S+$/i.test(url) ? url : null, start: out.length });
      } else {
        const link = links.pop();
        if (link?.href) {
          const label = decodeEntities(out.slice(link.start)).trim();
          const bare = link.href.replace(/^mailto:/i, "");
          if (!label) out += link.href;
          else if (label !== link.href && label !== bare) out += ` (${link.href})`;
        }
      }
      continue;
    }
    if (tag === "br") out += "\n";
    else if (/^(p|div|li|tr|h[1-6]|table|ul|ol|pre|hr)$/.test(tag)) out += "\n";
  }
  return decodeEntities(out)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ATTRIBUTION_RE =
  /^(?:on|le|am|el|il|op|em|w dniu)\b.{0,300}(?:wrote|a écrit|schrieb|escribió|ha scritto|schreef|escreveu|napisał\(a\)|napisał)\s*:\s*$/i;
const ATTRIBUTION_RU_RE = /(?:написал|написала|написал\(а\)|пишет)\s*:\s*$/i;
const SEPARATOR_RE = /^(?:-{2,}\s*(?:original message|forwarded message|исходное сообщение|пересылаемое сообщение)\s*-{2,}|_{10,}|begin forwarded message:)\s*$/i;
const HEADER_LINE_RE = /^\*?(?:from|von|de|от|кому|to|sent|date|gesendet|envoyé|отправлено|дата|subject|betreff|objet|тема|cc)\s*:/i;
const MOBILE_SIG_RE = /^(?:sent from my \w+.*|get outlook for \w+.*|sent from (?:mail|outlook|yahoo mail) for .*|отправлено с (?:iphone|моего .*))$/i;

/** True when the first line from `from` on that has text starts with `>`. */
function nextTextStartsQuoted(lines: string[], from: number): boolean {
  for (let j = from; j < lines.length; j++) if (lines[j]!.trim()) return /^\s*>/.test(lines[j]!);
  return false;
}

/**
 * Only the new part of a reply: cut at the quoted history ("On … wrote:", Apple Mail and Gmail
 * alike, also wrapped over two lines; Outlook's "From: … Sent: …" block or "-----Original
 * Message-----"; a long underscore line) and at the signature delimiter ("-- "); then drop `>`
 * lines and a trailing "Sent from my iPhone".
 */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const two = i + 1 < lines.length ? `${line} ${lines[i + 1]!.trim()}` : line;
    const isAttribution = (s: string) => ATTRIBUTION_RE.test(s) || (ATTRIBUTION_RU_RE.test(s) && /\d|@/.test(s));
    // Any language: "<date>, <name> <address>:" right before quoted lines (Gmail in Russian has no "wrote").
    const genericAttribution = /<[^<>@\s]+@[^<>\s]+>\s*:\s*$/.test(line) && /\d/.test(line) && nextTextStartsQuoted(lines, i + 1);
    if (
      genericAttribution ||
      line === "--" ||
      lines[i] === "-- " ||
      SEPARATOR_RE.test(line) ||
      isAttribution(line) ||
      (/^(?:on|le|am|el|il)\b/i.test(line) && !/:\s*$/.test(line) && isAttribution(two))
    ) {
      end = i;
      break;
    }
    // Outlook: "From: …" followed within a few lines by "Sent:"/"Date:" and "To:"/"Subject:".
    if (/^\*?(?:from|von|de|от)\s*:/i.test(line)) {
      const next = lines.slice(i + 1, i + 6).map((l) => l.trim());
      if (next.filter((l) => HEADER_LINE_RE.test(l)).length >= 2) {
        end = i;
        break;
      }
    }
  }
  const kept = lines.slice(0, end).filter((l) => !/^\s*>/.test(l));
  while (kept.length && !kept[kept.length - 1]!.trim()) kept.pop();
  if (kept.length && MOBILE_SIG_RE.test(kept[kept.length - 1]!.trim())) kept.pop();
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function bodyText(email: { text?: unknown; html?: unknown }): string {
  const text = typeof email.text === "string" ? capBody(email.text) : "";
  return text.trim() ? text : typeof email.html === "string" ? htmlToText(email.html) : "";
}

/** The email's text as forwarded: the plain-text part, else the HTML made plain; at most MAX_BODY_CHARS of either is read. */
export function fullBody(email: { text?: unknown; html?: unknown }): string {
  return bodyText(email).replace(/\r\n?/g, "\n").trim();
}

/** The reply's text: the plain-text part, else the HTML made plain; then without quotes. */
export function replyBody(email: { text?: unknown; html?: unknown }): { full: string; reply: string } {
  const full = bodyText(email);
  return { full: full.replace(/\r\n?/g, "\n").trim(), reply: stripQuoted(full) };
}
