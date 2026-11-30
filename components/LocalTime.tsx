"use client";

/**
 * A time range in the viewer's own time zone ("your time: 7:00–9:00 PM CEST"). Rendered in the
 * browser: the server doesn't know the viewer's zone, so the first paint may differ, which React
 * is told to accept.
 */
export function LocalTime({ startMs, endMs }: { startMs: number; endMs: number }) {
  const fmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const day = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
  const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(startMs).find((p) => p.type === "timeZoneName")?.value ?? "";
  return (
    <span suppressHydrationWarning>
      {day.format(startMs)}, {fmt.format(startMs)}–{fmt.format(endMs)} {zone}
    </span>
  );
}
