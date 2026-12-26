import { auth } from "@clerk/nextjs/server";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { logCourseUse } from "@/lib/course-log-visit";
import { lessonLiveSession, viewerLesson } from "@/lib/lesson-access";
import { lessonVideoAssetIds } from "@/lib/lesson-videos";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { isSafeSlug } from "@/lib/slug";
import { MAX_REPORT_SECONDS } from "@/lib/watch-time";

/** Reports one signed-in person may send a minute (per server). A lesson page sends a few an hour. */
export const REPORTS_PER_MINUTE = 20;
const MAX_PEOPLE = 5000;
const recent = new Map<string, { minute: number; n: number }>();

function tooMany(userId: string, nowMs: number): boolean {
  const minute = Math.floor(nowMs / 60_000);
  if (recent.size >= MAX_PEOPLE) recent.clear(); // only a brake: forgetting is safe
  const at = recent.get(userId);
  const n = at?.minute === minute ? at.n + 1 : 1;
  recent.set(userId, { minute, n });
  return n > REPORTS_PER_MINUTE;
}

/** For tests. */
export function resetReportThrottle(): void {
  recent.clear();
}

/**
 * What only the browser knows, for the course log (POST /api/course-log): seconds of a recording
 * played, and that the Zoom link of a live session was pressed. Returns the HTTP status.
 *
 * Checked like the lesson page itself: signed in, may view the course now, and the lesson is one this
 * viewer may see. A recording must be one that lesson page renders (lib/lesson-videos.ts), and the
 * Zoom link needs a live session on that page now. How many seconds count is decided in Redis, never
 * more than the real time that has passed (lib/course-log.ts).
 */
export async function reportCourseUse(input: unknown, nowMs: number = Date.now()): Promise<number> {
  const { offering, lesson, kind, assetId, seconds } = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof offering !== "string" || typeof lesson !== "string" || !isSafeSlug(offering) || !isSafeSlug(lesson)) return 400;
  if (kind === "video") {
    if (typeof assetId !== "string" || !isSafeSlug(assetId)) return 400;
    if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1) return 400;
  } else if (kind !== "zoom") {
    return 400;
  }

  const { userId } = await auth();
  if (!userId) return 401;
  if (tooMany(userId, nowMs)) return 429;
  if (!(await canViewOffering(await getCurrentUserEmail(), offering))) return 403;
  const viewer = await viewerLesson(offering, lesson);
  if (!viewer) return 404;

  if (kind === "zoom") {
    if (!lessonLiveSession(offering, viewer.offering, lesson)) return 404;
    await logCourseUse(offering, { kind: "zoom", page: lesson });
    return 204;
  }
  let videos: OfferingVideoMap;
  try {
    videos = loadOfferingVideos(offering);
  } catch {
    return 404;
  }
  const asset = assetId as string;
  if (!Object.hasOwn(videos, asset) || !(await lessonVideoAssetIds(offering, viewer, videos)).has(asset)) return 404;
  await logCourseUse(offering, { kind: "video", asset, seconds: Math.min(seconds as number, MAX_REPORT_SECONDS) });
  return 204;
}
