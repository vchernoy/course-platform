import type { ReactNode } from "react";
import { LocalTime } from "@/components/LocalTime";
import { SESSION_ZONES, sessionDate, sessionTimeRange, type LiveSession, type LiveState } from "@/lib/live-sessions";

/**
 * The "Live session" block at the top of a lesson's first page, before and during the session.
 * Gone once it has ended (the recording takes its place). Zoom details only when given: the lesson
 * page passes them for enrolled students and editors.
 */
export function LiveSessionCard({
  live,
  state,
  note,
  calendar,
  joinNote,
}: {
  live: LiveSession;
  state: Exclude<LiveState, "ended">;
  note?: ReactNode;
  /** "Add to calendar" links for this session: Google Calendar, and an .ics for Apple / Outlook. */
  calendar?: { googleUrl: string; icsUrl: string };
  /** Zoom registration (#68) without a link to show: the team's note, contact the team, or "try again". */
  joinNote?: "team" | "unavailable" | "denied";
}) {
  const zoom = live.zoom;
  return (
    <section
      aria-label="Live session"
      data-live-session={state}
      className="mt-6 rounded-xl border border-sky-200 bg-sky-50 p-5 text-sm text-zinc-800"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-zinc-900">Live session · {sessionDate(live)}</h2>
        {state === "live" ? (
          <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-white">Live now</span>
        ) : null}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {SESSION_ZONES.map((z) => (
          <li key={z.label}>
            <span className="font-medium">{z.label}</span> {sessionTimeRange(live, z.timeZone)}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-zinc-600">
        Your time: <LocalTime startMs={live.startMs} endMs={live.endMs} />
      </p>
      {live.topics.length ? (
        <div className="mt-3">
          <p className="font-medium text-zinc-900">Topics</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {live.topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {zoom ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          <a
            href={zoom.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white hover:bg-zinc-800"
          >
            Join on Zoom
          </a>
          {zoom.meetingId ? (
            <span>
              Meeting ID <span className="font-mono font-medium">{zoom.meetingId}</span>
            </span>
          ) : null}
          {zoom.passcode ? (
            <span>
              Passcode <span className="font-mono font-medium">{zoom.passcode}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      {!zoom && joinNote === "team" ? (
        <p className="mt-4 text-zinc-700" data-zoom-note="team">
          Each student sees their own <span className="font-medium">Join on Zoom</span> link here (Zoom registration). Start the meeting from your Zoom app.
        </p>
      ) : null}
      {!zoom && joinNote === "unavailable" ? (
        <p className="mt-4 text-zinc-700" data-zoom-note="unavailable">
          Your personal Zoom link isn&apos;t ready. Refresh this page in a minute; if it still isn&apos;t here, use <span className="font-medium">Ask the course team</span> below.
        </p>
      ) : null}
      {!zoom && joinNote === "denied" ? (
        <p className="mt-4 text-zinc-700" data-zoom-note="denied">
          Your place in the live call needs a confirmation from the course team. Please write to them with <span className="font-medium">Ask the course team</span> below. The rest of the course is open to you as usual.
        </p>
      ) : null}
      {calendar && state === "upcoming" ? (
        <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1" data-add-to-calendar>
          <span className="font-medium text-zinc-900">Add to calendar:</span>
          <a href={calendar.googleUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-zinc-950">
            Google Calendar
          </a>
          <a href={calendar.icsUrl} className="underline underline-offset-2 hover:text-zinc-950">
            Apple / Outlook (.ics)
          </a>
        </p>
      ) : null}
      {note ? <div className="lesson-mdx mt-4 max-w-none text-sm">{note}</div> : null}
    </section>
  );
}
