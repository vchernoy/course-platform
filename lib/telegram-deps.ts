import { clerkClient } from "@clerk/nextjs/server";
import { accountName } from "@/lib/account-name";
import { sendAlert } from "@/lib/alerts";
import { customerOfOffering } from "@/lib/content-roots";
import { listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { telegramChatOwner } from "@/lib/sources";
import { emailHasOfferingAccess } from "@/lib/students";
import { parseTelegramLink, TelegramApi, telegramLinkSecret, type TelegramConfig } from "@/lib/telegram";
import { assignedElsewhere, pausedChats, type BotDeps, type BotUser, type GroupOffering } from "@/lib/telegram-bot";
import { allClerkUsers, everyonesState, metaField, patchState, readState, userStateStore, type Person, type StateValues } from "@/lib/user-state";
import { verifiedAccountEmail } from "@/lib/verified-email";

type ClerkUser = Awaited<ReturnType<Awaited<ReturnType<typeof clerkClient>>["users"]["getUser"]>>;

/**
 * The bot's view of a Clerk user. `state`: their stored state (lib/user-state.ts readState);
 * without it, the Clerk metadata.
 */
export function toBotUser(user: ClerkUser, state: StateValues = { telegram: metaField(user.privateMetadata, "telegram") }): BotUser {
  // Same choice as getCurrentUserEmail: only a verified address counts (#91).
  const email = verifiedAccountEmail(user);
  return { id: user.id, ...(email ? { email } : {}), telegram: parseTelegramLink(state.telegram) };
}

/**
 * People listed from Redis by linkedUsers, by their Redis person key (the id they are listed under), so the daily
 * cleanup can save their link without a Clerk call (and for a person whose Clerk user is in another
 * Clerk application).
 */
const listedPeople = new Map<string, Person>();

/** Customer of an offering that names a group; null (which only ever pauses an assigned group) when it can't be read. */
function customerOrNull(slug: string): string | null {
  try {
    return customerOfOffering(slug);
  } catch {
    return null;
  }
}

/** The offering's folder is there, but its offering.yaml can't be loaded. A deleted offering is not "unreadable". */
export function offeringUnreadable(slug: string): boolean {
  if (!listOfferingSlugs().includes(slug)) return false;
  try {
    loadOffering(slug);
    return false;
  } catch {
    return true;
  }
}

/** Groups already reported as not assigned to a customer: once per process, not on every bot update. */
const reportedUnassigned = new Set<string>();

/**
 * Offerings with a Telegram group in offering.yaml, each with its customer and the customer the group
 * is assigned to. A broken offering never stops the others.
 */
export function telegramGroups(): GroupOffering[] {
  const out: GroupOffering[] = [];
  for (const slug of listOfferingSlugs()) {
    let group: Pick<GroupOffering, "title" | "chatId"> | undefined;
    try {
      const o = loadOffering(slug);
      if (o.telegram) group = { title: o.title, chatId: o.telegram.chatId };
    } catch {
      // logged where offerings are loaded for pages
    }
    // Outside the try: once an offering names a group, the group stays in the list whatever happens
    // next. The daily cleanup reads a missing one as a group no offering uses any more.
    if (group) out.push({ slug, ...group, customer: customerOrNull(slug), chatOwner: telegramChatOwner(group.chatId) });
  }
  for (const chatId of pausedChats(out)) {
    const named = out.filter((g) => g.chatId === chatId);
    if (named.length > 1) {
      console.error(`[telegram] group ${chatId} is named by several offerings (${named.map((g) => g.slug).join(", ")}); it is paused until only one names it`);
    }
    for (const g of named.filter(assignedElsewhere)) {
      console.error(`[telegram] group ${chatId} is assigned to customer ${g.chatOwner} (telegramChats in sources.yaml), but offering ${g.slug} of ${g.customer ?? "an unknown customer"} names it; it is paused until one of them is corrected`);
    }
  }
  for (const g of out) {
    if (g.chatOwner || reportedUnassigned.has(g.chatId)) continue;
    reportedUnassigned.add(g.chatId);
    console.warn(`[telegram] group ${g.chatId} (offering ${g.slug}) is not assigned to a customer yet; it works as before. Add it to telegramChats in sources.yaml`);
  }
  return out;
}

export async function botDeps(config: TelegramConfig): Promise<BotDeps> {
  const api = new TelegramApi(config.token);
  const clerk = await clerkClient();
  let groups: GroupOffering[] | null = null;
  return {
    call: (method, body) => api.call(method, body),
    getUser: async (userId) => {
      let user: ClerkUser;
      try {
        user = await clerk.users.getUser(userId);
      } catch {
        return null;
      }
      // A Redis failure here throws (no stale Clerk copy): the update is answered "try again".
      return toBotUser(user, await readState(user, ["telegram"], { strict: true }));
    },
    // Deep-merges into the stored link (null removes a key), as Clerk metadata did.
    saveTelegram: async (userId, patch) => {
      const listed = userStateStore() ? listedPeople.get(userId) : undefined;
      if (!listed && userId.startsWith("ap:user:")) throw new Error("listed person is no longer known; run the cleanup again");
      const owner = listed ?? (await clerk.users.getUser(userId));
      await patchState(owner, "telegram", () => patch);
    },
    hasAccess: (email, offering) => emailHasOfferingAccess(email, offering),
    joinOpen: (offering) => {
      try {
        return offeringReleased(loadOffering(offering));
      } catch {
        return false;
      }
    },
    groups: () => (groups ??= telegramGroups()),
    offeringUnreadable,
    notifyOwner: async (text) => {
      if (config.ownerChatId) {
        await api.sendMessage(config.ownerChatId, text).catch((e) => console.error(`[telegram] owner note failed: ${e instanceof Error ? e.message : "error"}`));
      } else {
        // Alerts mask emails; the admin page shows who.
        await sendAlert({ title: "Telegram group", details: { Note: text } });
      }
    },
    linkSecret: telegramLinkSecret(config),
    nowSeconds: () => Math.floor(Date.now() / 1000),
  };
}

/** Everyone with a linked Telegram account (lib/user-state.ts everyonesState; enough for a course platform's size), with the name on their account when it has one. */
export async function linkedUsers(max = 5000, opts: Omit<NonNullable<Parameters<typeof everyonesState>[1]>, "max"> = {}): Promise<(BotUser & { name?: string })[]> {
  const out: (BotUser & { name?: string })[] = [];
  // The accounts are listed anyway: their names are read on the way (the stored state has none).
  const names = new Map<string, string>();
  const users = async () => {
    const list = await (opts.users ?? (() => allClerkUsers(max)))();
    for (const u of list) {
      // ClerkLike names only what the stored state needs; the listed accounts are whole.
      const name = accountName(u as Parameters<typeof accountName>[0]);
      if (name) names.set(u.id, name);
    }
    return list;
  };
  for (const p of await everyonesState(["telegram"], { ...opts, max, users })) {
    const telegram = parseTelegramLink(p.values.telegram);
    if (!telegram) continue;
    // A Redis person is listed by their unique Redis key (one Clerk id can sit on two people after an
    // email change); only Clerk-backed users are listed by their Clerk id.
    const id = p.key ?? p.clerkId;
    if (!id) continue;
    if (p.email && p.key) listedPeople.set(id, { email: p.email, clerkId: p.clerkId ?? "" });
    const name = p.clerkId ? names.get(p.clerkId) : undefined;
    out.push({ id, ...(p.email ? { email: p.email } : {}), ...(name ? { name } : {}), telegram });
  }
  return out;
}
