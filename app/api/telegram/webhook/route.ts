import { logErrorText } from "@/lib/log-error";
import { telegramConfig, webhookSecretMatches } from "@/lib/telegram";
import { handleUpdate } from "@/lib/telegram-bot";
import { botDeps } from "@/lib/telegram-deps";
import { readSmallJson } from "@/lib/small-json-body";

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
  const input = await readSmallJson(request, 256 * 1024);
  if (input.tooLarge) return new Response("Too large", { status: 413 });
  if (input.body === null) return Response.json({ ok: true });
  try {
    await handleUpdate(input.body, await botDeps(config));
  } catch (e) {
    console.error(`[telegram] update failed: ${logErrorText(e)}`);
  }
  return Response.json({ ok: true });
}
