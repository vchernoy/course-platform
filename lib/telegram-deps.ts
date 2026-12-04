import { clerkClient } from "@clerk/nextjs/server";
import { sendAlert } from "@/lib/alerts";
import { listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { emailHasOfferingAccess } from "@/lib/students";
import { parseTelegramLink, TelegramApi, type TelegramConfig } from "@/lib/telegram";
import { sharedChats, type BotDeps, type BotUser, type GroupOffering } from "@/lib/telegram-bot";
import { verifiedAccountEmail } from "@/lib/verified-email";

type ClerkUser = Awaited<ReturnType<Awaited<ReturnType<typeof clerkClient>>["users"]["getUser"]>>;

export function toBotUser(user: ClerkUser): BotUser {
  // Same choice as getCurrentUserEmail: only a verified address counts (#91).
  const email = verifiedAccountEmail(user);
  return { id: user.id, ...(email ? { email } : {}), telegram: parseTelegramLink((user.privateMetadata as Record<string, unknown> | undefined)?.telegram) };
}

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
      try {
        return toBotUser(await clerk.users.getUser(userId));
      } catch {
        return null;
      }
    },
    saveTelegram: async (userId, patch) => {
      await clerk.users.updateUserMetadata(userId, { privateMetadata: { telegram: patch } });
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

/** Every Clerk user with a linked Telegram account (pages of 100; enough for a course platform's size). */
export async function linkedUsers(max = 5000): Promise<BotUser[]> {
  const clerk = await clerkClient();
  const out: BotUser[] = [];
  for (let offset = 0; offset < max; offset += 100) {
    const page = await clerk.users.getUserList({ limit: 100, offset });
    for (const u of page.data) {
      const b = toBotUser(u);
      if (b.telegram) out.push(b);
    }
    if (page.data.length < 100) break;
  }
  return out;
}
