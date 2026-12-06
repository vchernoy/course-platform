import { timingSafeEqual } from "crypto";
import { telegramConfig } from "@/lib/telegram";
import { removeExpiredMembers } from "@/lib/telegram-bot";
import { botDeps, linkedUsers } from "@/lib/telegram-deps";

export const runtime = "nodejs";
export const maxDuration = 300;

function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Daily (vercel.json schedules): removes from course Telegram groups everyone who has no access to that
 * offering any more (lib/telegram-bot.ts). Bearer CRON_SECRET, like the other cron jobs. Counts only.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return Response.json({ ok: false, reason: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return new Response("Unauthorized", { status: 401 });
  const config = telegramConfig();
  if (!config) return Response.json({ ok: true, skipped: "Telegram bot is not configured", removed: 0 });
  const users = await linkedUsers();
  const removed = await removeExpiredMembers(users, await botDeps(config));
  return Response.json({ ok: true, linked: users.length, removed });
}
