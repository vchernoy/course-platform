import { headers } from "next/headers";
import { after } from "next/server";
import { canAccessOffering, canEditOffering, getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { courseLogStore, logErrorText, type CourseUse } from "@/lib/course-log";
import type { ViewerLesson } from "@/lib/offering-release";

/**
 * Writes one thing the signed-in person just did into their course log (lib/course-log.ts). Callers
 * have already checked that they may open the course.
 *
 * - Written after the response (next/server `after`) with one Redis command, so it never slows or
 *   fails the page or the save it belongs to. A failed write is logged without an email address.
 * - The course's owners and editors are logged only when they are enrolled themselves, and never
 *   while they view the course as a student or a visitor: that is checking the course, not taking it.
 * - Without Redis nothing is logged.
 */
export async function logCourseUse(offering: string, use: CourseUse): Promise<void> {
  try {
    const store = courseLogStore();
    if (!store) return;
    const email = await getCurrentUserEmail();
    if (!email) return;
    if (canEditOffering(email, offering) && (!canAccessOffering(email, offering) || (await viewAsFor(email, offering)) !== null)) return;
    // The time it happened, not the time it is written.
    const now = Date.now();
    after(async () => {
      try {
        await store.record(offering, email, use, now);
      } catch (e) {
        console.error(`[course-log] ${offering}: ${use.kind} not logged: ${logErrorText(e)}`);
      }
    });
  } catch (e) {
    console.error(`[course-log] ${offering}: ${use.kind} not logged: ${logErrorText(e)}`);
  }
}

/**
 * On a lesson page: logs that it was opened. Not a page students can't open yet, and not the render
 * that answers a form on the page itself ("Mark as done") or that a browser fetches ahead of time.
 */
export async function logPageOpened(offering: string, lesson: ViewerLesson): Promise<void> {
  if (lesson.release) return;
  try {
    const h = await headers();
    // A form posted without JavaScript has no next-action header, but a page view never has a body.
    if (h.has("next-action") || h.has("content-type") || /prefetch/.test(h.get("sec-purpose") ?? "")) return;
  } catch (e) {
    console.error(`[course-log] ${offering}: page not logged: ${logErrorText(e)}`);
    return;
  }
  await logCourseUse(offering, { kind: "page", page: lesson.slug });
}
