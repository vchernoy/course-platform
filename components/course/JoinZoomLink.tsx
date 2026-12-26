"use client";

import { sendCourseUse } from "@/lib/course-log-client";

/**
 * "Join on Zoom": an ordinary link that also notes in the course log that it was pressed. The link
 * works the same when the note can't be sent.
 */
export function JoinZoomLink({ url, log }: { url: string; log?: { offering: string; lesson: string } }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={log ? () => sendCourseUse({ ...log, kind: "zoom" }) : undefined}
      className="inline-flex rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white hover:bg-zinc-800"
    >
      Join on Zoom
    </a>
  );
}
