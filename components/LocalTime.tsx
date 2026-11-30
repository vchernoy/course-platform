"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/**
 * A time range in the viewer's own time zone ("Sun, Jun 20, 7:00–9:00 PM CEST"). The server
 * doesn't know the viewer's zone, so it renders nothing here and the browser fills it in after
 * hydration (server snapshot: null; client snapshot: the formatted text).
 */
export function LocalTime({ startMs, endMs }: { startMs: number; endMs: number }) {
  const text = useSyncExternalStore(
    noSubscribe,
    () => {
      const fmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
      const day = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
      const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(startMs).find((p) => p.type === "timeZoneName")?.value ?? "";
      return `${day.format(startMs)}, ${fmt.format(startMs)}–${fmt.format(endMs)} ${zone}`.trim();
    },
    () => null
  );
  return <span data-local-time>{text ?? "…"}</span>;
}
