import { clerkClient } from "@clerk/nextjs/server";
import { sendAlert } from "@/lib/alerts";
import { listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { emailHasOfferingAccess } from "@/lib/students";
import { parseTelegramLink, TelegramApi, type TelegramConfig } from "@/lib/telegram";
import { sharedChats, type BotDeps, type BotUser, type GroupOffering } from "@/lib/telegram-bot";
import { everyonesState, metaField, patchState, readState, userStateStore, type Person, type StateValues } from "@/lib/user-state";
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

/** Offerings with a Telegram group in offering.yaml. A broken offering never stops the others. */
export function telegramGroups(): GroupOffering[] {
  const out: GroupOffering[] = [];
  for (const slug of listOfferingSlugs()) {
    try {
      const o = loadOffering(slug);
      if (o.telegram) out.push({ slug, title: o.title, chatId: o.telegram.chatId });
    } catch {
      // logged where offerings are loaded for pages
    }
  }
  for (const chatId of sharedChats(out)) {
    const slugs = out.filter((g) => g.chatId === chatId).map((g) => g.slug);
    console.error(`[telegram] group ${chatId} is named by several offerings (${slugs.join(", ")}); it is paused until only one names it`);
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
    notifyOwner: async (text) => {
      if (config.ownerChatId) {
        await api.sendMessage(config.ownerChatId, text).catch((e) => console.error(`[telegram] owner note failed: ${e instanceof Error ? e.message : "error"}`));
      } else {
        // Alerts mask emails; the admin page shows who.
        await sendAlert({ title: "Telegram group", details: { Note: text } });
      }
    },
    linkSecret: config.webhookSecret,
    nowSeconds: () => Math.floor(Date.now() / 1000),
  };
}

/** Everyone with a linked Telegram account (lib/user-state.ts everyonesState; enough for a course platform's size). */
export async function linkedUsers(max = 5000, opts: Omit<Parameters<typeof everyonesState>[1], "max"> = {}): Promise<BotUser[]> {
  const out: BotUser[] = [];
  for (const p of await everyonesState(["telegram"], { ...opts, max })) {
    const telegram = parseTelegramLink(p.values.telegram);
    if (!telegram) continue;
    // A Redis person is listed by their unique Redis key (one Clerk id can sit on two people after an
    // email change); only Clerk-backed users are listed by their Clerk id.
    const id = p.key ?? p.clerkId;
    if (!id) continue;
    if (p.email && p.key) listedPeople.set(id, { email: p.email, clerkId: p.clerkId ?? "" });
    out.push({ id, ...(p.email ? { email: p.email } : {}), telegram });
  }
  return out;
}
