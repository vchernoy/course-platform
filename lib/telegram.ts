import { createHmac, timingSafeEqual } from "crypto";

/**
 * Telegram (#97): a bot that lets only people with access to an offering into its private group.
 *
 *   TELEGRAM_BOT_TOKEN       from @BotFather (Vercel only; never in chat or a repo)
 *   TELEGRAM_BOT_USERNAME    the bot's @name without "@", for t.me links
 *   TELEGRAM_WEBHOOK_SECRET  random string; Telegram sends it back on every update
 *   TELEGRAM_LINK_SECRET     optional random string that keys the sign-in links (telegramLinkSecret);
 *                            without it, the webhook secret does (domain-separated)
 *   TELEGRAM_OWNER_CHAT_ID   optional: the owner's chat with the bot, for "joined / removed" notes
 *
 * Telegram never shows a user's email, so the check goes through the site: a signed-in student opens
 * t.me/<bot>?start=<token>; the token names their Clerk user. The bot links that Telegram account to
 * the Clerk user and answers with personal invite links (join requests, named after the Clerk user).
 * A join request is approved only when it comes from the Telegram account linked to the user the link
 * was made for, and that user has access to the group's offering now.
 */

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export type TelegramConfig = { token: string; username: string; webhookSecret: string; ownerChatId?: string };

export function telegramConfig(env: Env = process.env): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const username = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!token || !username || !webhookSecret || !/^[A-Za-z0-9_]{5,64}$/.test(username) || !/^[A-Za-z0-9_-]{16,256}$/.test(webhookSecret)) return null;
  const owner = env.TELEGRAM_OWNER_CHAT_ID?.trim();
  return { token, username, webhookSecret, ...(owner && /^-?\d{1,20}$/.test(owner) ? { ownerChatId: owner } : {}) };
}

/** Telegram's own check on each webhook call (X-Telegram-Bot-Api-Secret-Token). */
export function webhookSecretMatches(config: TelegramConfig, header: string | null): boolean {
  const a = Buffer.from(header ?? "");
  const b = Buffer.from(config.webhookSecret);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- sign-in link (start parameter): at most 64 characters of [A-Za-z0-9_-] ----

/**
 * The key start links are signed and read with: TELEGRAM_LINK_SECRET, or else the webhook secret as
 * is, so links are the same as before until the dedicated one is set. "own:" can't be part of a
 * webhook secret (see telegramConfig), so the two never give the same key.
 */
export function telegramLinkSecret(config: Pick<TelegramConfig, "webhookSecret">, env: Env = process.env): string {
  const own = env.TELEGRAM_LINK_SECRET?.trim();
  return own ? `own:${own}` : config.webhookSecret;
}

const CLERK_ID = /^user_([A-Za-z0-9]{10,32})$/;
const LINK_TTL_SECONDS = 30 * 60;

function linkSignature(secret: string, userId: string, exp: number): string {
  return createHmac("sha256", `course-platform telegram link v1:${secret}`).update(`${userId}|${exp}`).digest("base64url").slice(0, 22);
}

/** `<clerk id without user_>-<expiry, base36>-<signature>`; null for an unexpected user id. */
export function signStartToken(secret: string, userId: string, nowSeconds: number): string | null {
  const m = CLERK_ID.exec(userId);
  if (!m) return null;
  const exp = nowSeconds + LINK_TTL_SECONDS;
  return `${m[1]}-${exp.toString(36)}-${linkSignature(secret, userId, exp)}`;
}

/** The Clerk user id a start token was made for, or null (bad, tampered or expired). */
export function verifyStartToken(secret: string, token: string | undefined, nowSeconds: number): string | null {
  return readStartToken(secret, token, nowSeconds)?.userId ?? null;
}

/**
 * The user a valid start token was made for, and when it was made: its signed expiry minus the fixed
 * lifetime, so the token already carries its issue time. The bot links with a token only if it was
 * made after the current link (startTokenNewerThanLink): a used or leaked link can't link another
 * account, while a fresh one from the course page always can.
 */
export function readStartToken(secret: string, token: string | undefined, nowSeconds: number): { userId: string; issuedAt: number } | null {
  if (!token || token.length > 64) return null;
  const m = /^([A-Za-z0-9]{10,32})-([0-9a-z]{1,8})-([A-Za-z0-9_-]{22})$/.exec(token);
  if (!m) return null;
  const userId = `user_${m[1]}`;
  const exp = parseInt(m[2]!, 36);
  if (!Number.isSafeInteger(exp) || exp <= nowSeconds || exp > nowSeconds + LINK_TTL_SECONDS) return null;
  const a = Buffer.from(linkSignature(secret, userId, exp));
  const b = Buffer.from(m[3]!);
  return a.length === b.length && timingSafeEqual(a, b) ? { userId, issuedAt: exp - LINK_TTL_SECONDS } : null;
}

/** Whether a start token made at `issuedAt` (seconds) may (re)link: only one made after the current link. */
export function startTokenNewerThanLink(issuedAt: number, link: Pick<TelegramLink, "linkedAt"> | null): boolean {
  if (!link) return true;
  const linkedMs = Date.parse(link.linkedAt);
  // A stored link without a readable time: don't lock the student out of linking.
  return !Number.isFinite(linkedMs) || issuedAt * 1000 > linkedMs;
}

/** The invite link's name: the Clerk user it was made for (≤ 32 characters, no email). */
export function inviteName(userId: string): string | null {
  const m = CLERK_ID.exec(userId);
  return m ? m[1]! : null;
}

export function userFromInviteName(name: string | undefined): string | null {
  return name && /^[A-Za-z0-9]{10,32}$/.test(name) ? `user_${name}` : null;
}

export function startLink(config: TelegramConfig, token: string): string {
  return `https://t.me/${config.username}?start=${token}`;
}

// ---- what is stored per person (`telegram` in lib/user-state.ts: Redis, or Clerk privateMetadata) ----

export type TelegramLink = {
  id: number;
  username?: string;
  linkedAt: string;
  /** Groups the bot let this person into: chat id → offering slug. */
  chats?: Record<string, string>;
};

export function parseTelegramLink(raw: unknown): TelegramLink | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id <= 0 || typeof r.linkedAt !== "string") return null;
  const chats: Record<string, string> = {};
  if (r.chats && typeof r.chats === "object" && !Array.isArray(r.chats)) {
    for (const [k, v] of Object.entries(r.chats as Record<string, unknown>)) if (/^-\d{5,20}$/.test(k) && typeof v === "string") chats[k] = v;
  }
  return {
    id: r.id,
    ...(typeof r.username === "string" && /^[A-Za-z0-9_]{1,64}$/.test(r.username) ? { username: r.username } : {}),
    linkedAt: r.linkedAt,
    ...(Object.keys(chats).length ? { chats } : {}),
  };
}

/** offering.yaml `telegram: { chatId: -100… }` */
export function parseTelegramChatId(raw: unknown): string | null {
  const v = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  return /^-100\d{5,15}$/.test(v) ? v : null;
}

// ---- Bot API ----

export class TelegramApi {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch
  ) {}

  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
      // The token is in the URL: never include the URL in errors or logs.
      if (!data?.ok) throw new Error(`Telegram ${method}: ${data?.description?.slice(0, 200) ?? `HTTP ${res.status}`}`);
      return data.result as T;
    } finally {
      clearTimeout(timer);
    }
  }

  sendMessage(chatId: number | string, text: string, extra: Record<string, unknown> = {}) {
    return this.call("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  }
}
