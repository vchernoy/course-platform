/** What a lesson page tells POST /api/course-log (app/api/course-log/route.ts). */
export type BrowserUse = { offering: string; lesson: string } & ({ kind: "video"; assetId: string; seconds: number } | { kind: "zoom" });

/**
 * Sends one line for the course log. Fire and forget: it can't fail, delay or change anything on the
 * page, and `keepalive` lets it finish while the page is being left.
 */
export function sendCourseUse(use: BrowserUse): void {
  try {
    void fetch("/api/course-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(use),
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // No log line then.
  }
}
