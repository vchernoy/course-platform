import { headers } from "next/headers";
import { after } from "next/server";
import { canAccessOffering, canEditOffering, getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { courseLogStore, type CourseUse } from "@/lib/course-log";
import { logErrorText } from "@/lib/log-error";
import type { ViewerLesson } from "@/lib/offering-release";

/** How long the write may take. Upstash's client tries again by itself, which can add up to many seconds. */
export const WRITE_LIMIT_MS = 3000;

/** Stops waiting for the write after WRITE_LIMIT_MS, so a slow Redis doesn't keep the function running. */
async function inTime(write: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${WRITE_LIMIT_MS / 1000} s`)), WRITE_LIMIT_MS);
  });
  try {
    await Promise.race([write, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Writes one thing the signed-in person just did into their course log (lib/course-log.ts). Callers
 * have already checked that they may open the course.
 *
 * - Written after the response (next/server `after`) with one Redis command, so it never slows or
 *   fails the page or the save it belongs to. A failed write is logged without an email address, and
 *   so is one that takes longer than WRITE_LIMIT_MS (its entry may be missing then).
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
        await inTime(store.record(offering, email, use, now));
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
