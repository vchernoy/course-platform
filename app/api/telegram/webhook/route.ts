import { telegramConfig, webhookSecretMatches } from "@/lib/telegram";
import { handleUpdate } from "@/lib/telegram-bot";
import { botDeps } from "@/lib/telegram-deps";

export const runtime = "nodejs";

/**
 * Telegram Bot API webhook (#97). Telegram sends the secret set with setWebhook in
 * X-Telegram-Bot-Api-Secret-Token; anything else is 401. Always answers 200 once the update is
 * handled (or failed), so Telegram doesn't retry it forever; errors are logged without user data.
 */
export async function POST(request: Request) {
  const config = telegramConfig();
  if (!config) return new Response("Not found", { status: 404 });
  if (!webhookSecretMatches(config, request.headers.get("x-telegram-bot-api-secret-token"))) return new Response("Unauthorized", { status: 401 });
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > 256 * 1024) return new Response("Too large", { status: 413 });
  let update: unknown;
  try {
    update = await request.json();
  } catch {
    return Response.json({ ok: true });
  }
  try {
    await handleUpdate(update, await botDeps(config));
  } catch (e) {
    console.error(`[telegram] update failed: ${e instanceof Error ? e.message.slice(0, 300) : "error"}`);
  }
  return Response.json({ ok: true });
}
