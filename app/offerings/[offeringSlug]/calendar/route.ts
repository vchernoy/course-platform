import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { offeringCalendar } from "@/lib/live-sessions-load";
import { isSafeSlug } from "@/lib/slug";

/**
 * Live sessions of an offering as an .ics file (#60), at /offerings/<slug>/calendar (no extension in
 * the path: middleware.ts skips paths with a dot, and the access check needs Clerk middleware), for
 * people who may open the course: enrolled students and its editors. `?lesson=<module slug>` gives
 * that one session ("Apple / Outlook" on the lesson page). Zoom details included; drafts left out. A
 * route handler runs outside the course layout, so it checks access itself.
 */
export async function GET(request: Request, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  if (!(await canViewOffering(await getCurrentUserEmail(), offeringSlug))) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const lesson = url.searchParams.get("lesson") ?? undefined;
  if (lesson !== undefined && !isSafeSlug(lesson)) return new Response("Not found", { status: 404 });
  let body;
  try {
    body = offeringCalendar(offeringSlug, url.origin, { moduleSlug: lesson });
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (body === null) return new Response("Not found", { status: 404 });
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="${lesson ? `${offeringSlug}-${lesson}` : offeringSlug}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
