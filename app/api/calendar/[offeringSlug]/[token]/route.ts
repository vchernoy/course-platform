import { clerkClient } from "@clerk/nextjs/server";
import { canAccessOffering, canEditOffering, offeringOpenNow } from "@/lib/authz";
import { calendarFeedSecret, verifyFeedToken } from "@/lib/calendar-feed";
import { offeringCalendar } from "@/lib/live-sessions-load";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

/**
 * A student's subscribed calendar of an offering's live sessions (lib/calendar-feed.ts). Calendar
 * apps fetch it without a sign-in: the token names the Clerk user, and every fetch checks that this
 * user may still open the offering (enrolled and the offering released, or its owner or editor). Anything else is a plain 404.
 */
export async function GET(request: Request, { params }: { params: Promise<{ offeringSlug: string; token: string }> }) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const { offeringSlug, token } = await params;
  if (!isSafeSlug(offeringSlug)) return notFound();
  const userId = verifyFeedToken(calendarFeedSecret(), offeringSlug, token);
  if (!userId) return notFound();

  let email: string | undefined;
  try {
    const user = await (await clerkClient()).users.getUser(userId);
    const primary = user.primaryEmailAddress?.emailAddress ?? user.emailAddresses.find((a) => a.verification?.status === "verified")?.emailAddress;
    email = primary ? normalizeEmail(primary) : undefined;
  } catch {
    return notFound(); // deleted user, or Clerk unreachable (the calendar app tries again later)
  }
  if (!email) return notFound();
  // Owners and editors always; students only while the offering is released (#73).
  if (!canEditOffering(email, offeringSlug) && !(offeringOpenNow(offeringSlug) && canAccessOffering(email, offeringSlug))) return notFound();

  let body;
  try {
    body = offeringCalendar(offeringSlug, new URL(request.url).origin, { refreshHours: 6 });
  } catch {
    return notFound();
  }
  if (body === null) return notFound();
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `inline; filename="${offeringSlug}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
