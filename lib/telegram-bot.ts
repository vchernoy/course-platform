import { inviteName, readStartToken, startTokenNewerThanLink, userFromInviteName, type TelegramLink } from "@/lib/telegram";

/**
 * What the bot does with each Telegram update (#97), with every outside call passed in, so the rules
 * are tested without Telegram or Clerk. The webhook route and the daily cleanup wire in the real ones.
 */

export type BotUser = { id: string; email?: string; telegram: TelegramLink | null };
export type GroupOffering = {
  slug: string;
  title: string;
  chatId: string;
  /** The offering's customer (lib/content-roots.ts); null when unknown. */
  customer?: string | null;
  /** The customer that lists the chat under `telegramChats` (config/sources.yaml); null when none does. */
  chatOwner?: string | null;
};

/** The chat is assigned to a customer other than the offering's (#116). Never for a chat nobody lists. */
export function assignedElsewhere(g: GroupOffering): boolean {
  return Boolean(g.chatOwner) && g.chatOwner !== g.customer;
}

/**
 * Group chats in conflict: more than one offering names them in offering.yaml, or one of a customer
 * other than the one they are assigned to (`telegramChats`, #116). One platform bot serves every
 * customer, so a chat id copied into another offering must not let that offering's students in, nor
 * make the daily cleanup remove the group's real members. Such chats get no invites, no approvals and
 * no removals until the conflict is fixed.
 */
export function pausedChats(groups: readonly GroupOffering[]): Set<string> {
  const seen = new Set<string>();
  const paused = new Set<string>();
  for (const g of groups) {
    if (seen.has(g.chatId) || assignedElsewhere(g)) paused.add(g.chatId);
    seen.add(g.chatId);
  }
  return paused;
}

export type BotDeps = {
  call: (method: string, body: Record<string, unknown>) => Promise<unknown>;
  getUser: (userId: string) => Promise<BotUser | null>;
  /** Deep-merges into the person's stored `telegram` (null removes a key, as in Clerk metadata; lib/user-state.ts). */
  saveTelegram: (userId: string, patch: Record<string, unknown>) => Promise<void>;
  hasAccess: (email: string, offering: string) => boolean;
  /** Whether new students may join now (a draft or not-yet-open offering: no, #73). Default yes. Members already in stay. */
  joinOpen?: (offering: string) => boolean;
  groups: () => GroupOffering[];
  /** The offering exists but can't be read now (a mistake in its offering.yaml), so `groups` may miss its group. Default no. */
  offeringUnreadable?: (offering: string) => boolean;
  notifyOwner: (text: string) => Promise<void>;
  linkSecret: string;
  nowSeconds: () => number;
};

type TgUser = { id: number; is_bot?: boolean; username?: string; first_name?: string };
type Update = {
  message?: { chat: { id: number; type: string }; from?: TgUser; text?: string };
  chat_join_request?: { chat: { id: number; title?: string }; from: TgUser; user_chat_id?: number; invite_link?: { name?: string } };
  my_chat_member?: { chat: { id: number; type: string; title?: string }; new_chat_member: { status: string; user: TgUser } };
};

const INVITE_TTL_SECONDS = 24 * 3600;
const who = (u: TgUser) => (u.username ? `@${u.username}` : u.first_name ? u.first_name.slice(0, 64) : `id ${u.id}`);

export async function handleUpdate(raw: unknown, deps: BotDeps): Promise<void> {
  const update = (raw && typeof raw === "object" ? raw : {}) as Update;
  try {
    if (update.message) return await onMessage(update.message, deps);
    if (update.chat_join_request) return await onJoinRequest(update.chat_join_request, deps);
    if (update.my_chat_member) return await onBotMembership(update.my_chat_member, deps);
  } catch (e) {
    // The webhook acknowledges every update (Telegram's retries would hold the queue), so a failure
    // must leave the person a way to try again: a declined request can be made again with the same
    // personal link, and /start again from the course page.
    await recoverFromFailure(update, deps);
    throw e;
  }
}

async function recoverFromFailure(update: Update, deps: BotDeps): Promise<void> {
  const again = "Something went wrong on our side. Please try again in a minute: open the course page and press “Join the Telegram group”.";
  const req = update.chat_join_request;
  if (req) {
    await deps.call("declineChatJoinRequest", { chat_id: String(req.chat.id), user_id: req.from.id }).catch(() => undefined);
    if (req.user_chat_id) await deps.call("sendMessage", { chat_id: req.user_chat_id, text: again }).catch(() => undefined);
    await deps.notifyOwner(`A join request to ${req.chat.id} failed for ${who(req.from)}; they were asked to try again`).catch(() => undefined);
  } else if (update.message?.chat.type === "private") {
    await deps.call("sendMessage", { chat_id: update.message.chat.id, text: again }).catch(() => undefined);
  }
}

async function onMessage(msg: NonNullable<Update["message"]>, deps: BotDeps): Promise<void> {
  if (msg.chat.type !== "private" || !msg.from || msg.from.is_bot) return;
  const text = msg.text?.trim() ?? "";
  const token = text.startsWith("/start") ? text.split(/\s+/)[1] : undefined;
  // Anything but /start with a link token (a message, or a bare /start from Telegram's Start button):
  // explain how to join instead of calling it an expired link.
  if (!token) {
    await deps.call("sendMessage", { chat_id: msg.chat.id, text: "To join a course group, open the course page on the site and press “Join the Telegram group”." });
    return;
  }
  const verified = readStartToken(deps.linkSecret, token, deps.nowSeconds());
  if (!verified) {
    await deps.call("sendMessage", { chat_id: msg.chat.id, text: "This link has expired or isn't valid. Open the course page again and press “Join the Telegram group”." });
    return;
  }
  const userId = verified.userId;
  const user = await deps.getUser(userId);
  if (!user?.email) {
    await deps.call("sendMessage", { chat_id: msg.chat.id, text: "We couldn't find your account. Sign in on the site and try again." });
    return;
  }
  // Single use: a link made at or before the current link (this one once used, or an older one) links
  // nothing, so a leaked link can't move the student's Telegram link to another account. A new link
  // from the course page can.
  if (!startTokenNewerThanLink(verified.issuedAt, user.telegram)) {
    await deps.call("sendMessage", { chat_id: msg.chat.id, text: "This link was already used. Open the course page again and press “Join the Telegram group” for a new one." });
    return;
  }
  const paused = pausedChats(deps.groups());
  // Linking another Telegram account replaces the old one; the old one leaves the groups first. If
  // that fails, the old link (and its memberships) stays, so nothing is lost track of: try again later.
  if (user.telegram && user.telegram.id !== msg.from.id && user.telegram.chats) {
    // Nobody is taken out of a paused group, and no new link could be made for it: keep the old account.
    if (Object.keys(user.telegram.chats).some((chatId) => paused.has(chatId))) {
      await deps.call("sendMessage", { chat_id: msg.chat.id, text: "Your account is linked to another Telegram account, and it can't be switched right now because one of your course groups is paused. Please try again later." });
      return;
    }
    // As in the daily job: an offering that can't be read says nothing about who belongs in its group.
    if (Object.values(user.telegram.chats).some((offering) => deps.offeringUnreadable?.(offering))) {
      await deps.call("sendMessage", { chat_id: msg.chat.id, text: "Your account is linked to another Telegram account, and it can't be switched right now because one of your courses is temporarily unavailable. Please try again later." });
      return;
    }
    for (const chatId of Object.keys(user.telegram.chats)) {
      if (!(await removeFromChat(deps, chatId, user.telegram.id))) {
        await deps.call("sendMessage", { chat_id: msg.chat.id, text: "Your account is linked to another Telegram account, and we couldn't switch it just now. Please try again in a few minutes." });
        return;
      }
    }
  }
  await deps.saveTelegram(userId, {
    id: msg.from.id,
    username: msg.from.username ?? null,
    linkedAt: new Date(deps.nowSeconds() * 1000).toISOString(),
    ...(user.telegram && user.telegram.id !== msg.from.id ? { chats: null } : {}),
  });
  const name = inviteName(userId);
  const mine = deps.groups().filter((g) => !paused.has(g.chatId) && (deps.joinOpen?.(g.slug) ?? true) && deps.hasAccess(user.email!, g.slug));
  if (!name || !mine.length) {
    await deps.call("sendMessage", { chat_id: msg.chat.id, text: "Your Telegram is linked, but none of your courses has a Telegram group right now." });
    return;
  }
  const lines: string[] = [];
  for (const g of mine) {
    const link = (await deps.call("createChatInviteLink", {
      chat_id: g.chatId,
      name,
      creates_join_request: true,
      expire_date: deps.nowSeconds() + INVITE_TTL_SECONDS,
    })) as { invite_link?: string } | null;
    if (link?.invite_link) lines.push(`${g.title}: ${link.invite_link}`);
  }
  await deps.call("sendMessage", {
    chat_id: msg.chat.id,
    text: lines.length
      ? `Your Telegram is linked. Your personal link${lines.length > 1 ? "s" : ""} (valid 24 hours, only for you):\n\n${lines.join("\n")}\n\nTap it and send the request: it's approved automatically.`
      : "Your Telegram is linked, but we couldn't create an invite link. Please try again later.",
  });
}

async function onJoinRequest(req: NonNullable<Update["chat_join_request"]>, deps: BotDeps): Promise<void> {
  const chatId = String(req.chat.id);
  if (pausedChats(deps.groups()).has(chatId)) return; // in conflict: nobody is let in
  const group = deps.groups().find((g) => g.chatId === chatId);
  if (!group) return; // not a course group: leave it to the group's admins
  const userId = userFromInviteName(req.invite_link?.name);
  const user = userId ? await deps.getUser(userId) : null;
  const ok = Boolean(user?.email && user.telegram?.id === req.from.id && deps.hasAccess(user.email, group.slug) && (deps.joinOpen?.(group.slug) ?? true));
  if (ok && user && userId) {
    // Record first, approve second: if the record can't be saved, nobody gets in untracked (the
    // request stays pending for another try). If approving fails, the record stays: the approval may
    // have gone through with the answer lost, and a record of someone who isn't in the group only
    // costs a harmless ban + unban when their access ends.
    await deps.saveTelegram(userId, { chats: { [chatId]: group.slug } });
    await deps.call("approveChatJoinRequest", { chat_id: chatId, user_id: req.from.id });
    // A /start from another Telegram account may have relinked the student meanwhile (and taken the
    // old account out of the groups): then this account must not stay in untracked.
    const now = await deps.getUser(userId);
    if (now?.telegram?.id !== req.from.id) {
      const out = await removeFromChat(deps, chatId, req.from.id);
      await deps.notifyOwner(`${out ? "Removed" : "Couldn't remove"} ${who(req.from)} from ${group.title}: the student linked another Telegram account while joining`);
      return;
    }
    await deps.notifyOwner(`Joined ${group.title}: ${who(req.from)} (${user.email})`);
    return;
  }
  await deps.call("declineChatJoinRequest", { chat_id: chatId, user_id: req.from.id });
  if (req.user_chat_id) {
    await deps
      .call("sendMessage", { chat_id: req.user_chat_id, text: `To join “${group.title}”, open the course page on the site and press “Join the Telegram group”. The bot then sends you a personal link.` })
      .catch(() => undefined);
  }
  await deps.notifyOwner(`Declined a join request to ${group.title}: ${who(req.from)} (${user ? "link made for someone else, or no access" : "not through the site"})`);
}

async function onBotMembership(m: NonNullable<Update["my_chat_member"]>, deps: BotDeps): Promise<void> {
  if (m.new_chat_member.status !== "administrator" || (m.chat.type !== "supergroup" && m.chat.type !== "group")) return;
  await deps.call("sendMessage", {
    chat_id: m.chat.id,
    text: `This group's id is ${m.chat.id}. Put it in the course's offering.yaml:\ntelegram:\n  chatId: "${m.chat.id}"\nand don't share the group's own invite link (revoke it in Invite Links): students join through the course page.`,
  });
}

/**
 * Ban + unban: out of the group, yet free to come back through the site if access returns. True only
 * when both went through; otherwise the caller keeps the record and the next run repeats both (a
 * second ban of someone already out is harmless, and the unban must not be lost).
 */
async function removeFromChat(deps: BotDeps, chatId: string, telegramId: number): Promise<boolean> {
  try {
    await deps.call("banChatMember", { chat_id: chatId, user_id: telegramId, revoke_messages: false });
    await deps.call("unbanChatMember", { chat_id: chatId, user_id: telegramId, only_if_banned: true });
    return true;
  } catch (e) {
    console.error(`[telegram] remove from ${chatId} failed: ${e instanceof Error ? e.message : "error"}`);
    return false;
  }
}

/**
 * Daily cleanup: everyone the bot let into a course group who has no access to that offering any
 * more (refund, `until` passed, household member removed) is removed. Ban + unban, so they can come
 * back through the site if access returns. Returns how many were removed.
 */
export async function removeExpiredMembers(users: readonly BotUser[], deps: BotDeps): Promise<number> {
  const groups = new Map(deps.groups().map((g) => [g.chatId, g]));
  const paused = pausedChats(deps.groups());
  let removed = 0;
  for (const u of users) {
    const chats = u.telegram?.chats;
    if (!u.telegram || !chats) continue;
    for (const [chatId, offering] of Object.entries(chats)) {
      if (paused.has(chatId)) continue; // in conflict: remove nobody until that is fixed
      const g = groups.get(chatId);
      const stillIn = Boolean(u.email && g && g.slug === offering && deps.hasAccess(u.email, offering));
      if (stillIn) continue;
      // The offering they joined for can't be read: its group and their access are unknown, not gone.
      if (deps.offeringUnreadable?.(offering)) continue;
      // Also for a chat no offering points at any more (its chatId was changed or removed): the
      // person may still be in it. Keep the record until Telegram confirms, so the next run retries.
      if (!(await removeFromChat(deps, chatId, u.telegram.id))) {
        await deps.notifyOwner(`Couldn't remove (or unban) from ${g?.title ?? chatId}: ${u.telegram.username ? `@${u.telegram.username}` : `id ${u.telegram.id}`} (${u.email ?? "no email"}); will retry tomorrow`);
        continue;
      }
      await deps.saveTelegram(u.id, { chats: { [chatId]: null } });
      removed++;
      await deps.notifyOwner(`Removed from ${g?.title ?? chatId}: ${u.telegram.username ? `@${u.telegram.username}` : `id ${u.telegram.id}`} (${u.email ?? "no email"}): no access any more`);
    }
  }
  return removed;
}
