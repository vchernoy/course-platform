import { auth } from "@clerk/nextjs/server";
import { canAccessOfferingNow, getCurrentUserEmail, offeringOpenNow } from "@/lib/authz";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { signStartToken, startLink, telegramConfig, telegramLinkSecret } from "@/lib/telegram";

export const runtime = "nodejs";

/**
 * "Join the Telegram group" (#97): for a signed-in person with access, a fresh link to the bot with a
 * signed start token (valid 30 minutes). The link is made on click, so a page left open never holds
 * an expired one. Anyone else gets 404.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  const config = telegramConfig();
  const { userId } = await auth();
  if (!config || !userId || !isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  let hasGroup = false;
  try {
    hasGroup = Boolean(loadOffering(offeringSlug).telegram);
  } catch {
    hasGroup = false;
  }
  if (!hasGroup || !offeringOpenNow(offeringSlug) || !(await canAccessOfferingNow(await getCurrentUserEmail(), offeringSlug))) return new Response("Not found", { status: 404 });
  const token = signStartToken(telegramLinkSecret(config), userId, Math.floor(Date.now() / 1000));
  if (!token) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { location: startLink(config, token), "cache-control": "no-store" } });
}
