import type { ReactNode } from "react";
import type { AnnouncementState } from "@/lib/announcements";

export type RenderedAnnouncement = { id: string; title: string; date: string; state: AnnouncementState; body?: ReactNode };

/** Course announcements, newest first. Drafts and scheduled ones appear only for editors, marked. */
export function Announcements({ items }: { items: readonly RenderedAnnouncement[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="announcements" className="mt-8">
      <h2 id="announcements" className="sr-only">
        Announcements
      </h2>
      <ul className="space-y-3">
        {items.map((a) => (
          <li key={a.id} data-announcement={a.id} className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-zinc-800">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className="font-semibold text-zinc-900">📣 {a.title}</p>
              <span className="text-xs text-zinc-500">{a.date.slice(0, 10)}</span>
              {a.state === "draft" || a.state === "scheduled" ? (
                <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-amber-700" data-release={a.state}>
                  {a.state === "draft" ? "Draft" : "Scheduled"}
                </span>
              ) : null}
            </div>
            {a.body ? <div className="lesson-mdx mt-2 max-w-none text-sm">{a.body}</div> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
