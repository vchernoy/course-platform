import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { sessionsCalendar } from "@/lib/live-sessions";
import { offeringSessions } from "@/lib/live-sessions-load";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";

/**
 * All live sessions of an offering as an .ics file (#60), at /offerings/<slug>/calendar (no extension in
 * the path: middleware.ts skips paths with a dot, and the access check needs Clerk middleware), for people who may open the course:
 * enrolled students and its editors. Zoom details included; drafts left out. A route handler runs
 * outside the course layout, so it checks access itself.
 */
export async function GET(request: Request, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  if (!(await canViewOffering(await getCurrentUserEmail(), offeringSlug))) return new Response("Not found", { status: 404 });
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const drafts = new Set(offering.modules.filter((m) => m.draft).map((m) => m.slug));
  const body = sessionsCalendar({
    offeringSlug,
    offeringTitle: offering.title,
    siteOrigin: new URL(request.url).origin,
    sessions: offeringSessions(offeringSlug).filter((s) => !drafts.has(s.moduleSlug)),
    withZoom: true,
  });
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="${offeringSlug}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
