"use server";

import { redirect } from "next/navigation";
import { canAdminConnectTelegramBot, canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { PLATFORM_URL } from "@/lib/brand";
import { isSafeSlug } from "@/lib/slug";
import { TelegramApi, telegramConfig } from "@/lib/telegram";

/**
 * "Connect the bot" on the admin Telegram page (#97): points the bot's webhook at this platform, with
 * the secret Telegram sends back, and only the update types the bot handles. The bot is
 * platform-wide, so owners of all the customer's offerings only, not every offering owner (#118).
 */
export async function connectTelegramWebhookAction(formData: FormData): Promise<void> {
  const offering = String(formData.get("offering") ?? "");
  if (!isSafeSlug(offering)) return;
  const page = `/admin/offerings/${offering}/telegram`;
  const email = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(email, offering) || !canAdminConnectTelegramBot(email, offering)) redirect(page);
  const config = telegramConfig();
  if (!config) redirect(`${page}?webhook=missing`);
  let result = "ok";
  try {
    await new TelegramApi(config.token).call("setWebhook", {
      url: `${PLATFORM_URL}/api/telegram/webhook`,
      secret_token: config.webhookSecret,
      allowed_updates: ["message", "chat_join_request", "my_chat_member"],
      drop_pending_updates: false,
    });
  } catch (e) {
    console.error(`[telegram] setWebhook failed: ${e instanceof Error ? e.message : "error"}`);
    result = "failed";
  }
  redirect(`${page}?webhook=${result}`);
}
