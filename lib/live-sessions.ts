import { parseOpensAt } from "@/lib/offering-release";
import type { KnownKeys } from "@/lib/yaml-keys";

/**
 * Live sessions (#60). A lesson in offering.yaml may describe its live session:
 *
 *   live:
 *     at: "2027-06-20T09:00:00-07:00"   # start, with an offset
 *     duration: 2h                      # default 2h; e.g. 90m, 1h30m
 *     topics: [Robo-advisors, Tax Harvesting]
 *     zoom: { url: https://zoom.us/j/…, meetingId: "832 …", passcode: "…" }
 *     # or, a personal link per student through Zoom registration (#68; lib/zoom.ts):
 *     zoom: { registration: true, meetingId: "832 1234 5678" }
 *
 * Before and during the session the lesson's first page leads with a "Live session" block; after
 * it ends the block is gone (the recording, `video:`, takes its place). Zoom details are for
 * enrolled students and the offering's editors only: they never reach the browser otherwise (see
 * withoutZoom).
 */
export type ZoomDetails = { url: string; meetingId?: string; passcode?: string };
export type LiveSession = {
  at: string;
  startMs: number;
  endMs: number;
  topics: string[];
  zoom?: ZoomDetails;
  /** Registration required (#68): each student's own link comes from Zoom; nothing shared here. */
  zoomRegistration?: { meetingId: string };
};

const ZOOM_KEYS: KnownKeys<keyof ZoomDetails | "registration"> = {
  name: "a Zoom",
  keys: { url: true, meetingId: true, passcode: true, registration: true },
  secret: true,
};
/** The keys of `live:`. The file has `duration` for the end, and both kinds of Zoom meeting under `zoom`. */
export const LIVE_KEYS: KnownKeys<Exclude<keyof LiveSession, "startMs" | "endMs" | "zoomRegistration"> | "duration"> = {
  name: "a live session",
  keys: { at: true, duration: true, topics: true, zoom: ZOOM_KEYS },
};

export type LiveState = "upcoming" | "live" | "ended";

const DEFAULT_MINUTES = 120;
const WITH_TIME = /T\d{2}:\d{2}/;

/** "2h", "90m", "1h30m", "1h 30m" → minutes; null when unreadable or out of 5 min – 12 h. */
export function parseSessionDuration(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw)) return raw >= 5 && raw <= 720 ? raw : null;
  if (typeof raw !== "string") return null;
  const m = /^\s*(?:(\d{1,2})\s*h)?\s*(?:(\d{1,3})\s*m(?:in)?)?\s*$/i.exec(raw);
  if (!m || (!m[1] && !m[2])) return null;
  const minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return minutes >= 5 && minutes <= 720 ? minutes : null;
}

/** A Zoom (or any https) link: https only, so a page can never carry javascript: or http links. */
function httpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function shortText(raw: unknown, where: string, max = 80): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const v = typeof raw === "number" ? String(raw) : raw;
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${where} must be a short text`);
  return v.trim();
}

/** Validates a lesson's `live:` block; `where` names it in errors, e.g. "lessons[2].live". */
export function parseLiveSession(raw: unknown, where: string): LiveSession {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`offering.yaml: ${where} must be a mapping`);
  const r = raw as Record<string, unknown>;
  const at = typeof r.at === "string" ? r.at.trim() : "";
  const startMs = WITH_TIME.test(at) ? parseOpensAt(at) : null;
  if (startMs === null) {
    throw new Error(`offering.yaml: ${where}.at must be a date and time with an offset, in quotes, e.g. "2027-06-20T09:00:00-07:00"`);
  }
  const minutes = r.duration === undefined ? DEFAULT_MINUTES : parseSessionDuration(r.duration);
  if (minutes === null) throw new Error(`offering.yaml: ${where}.duration must be like 2h, 90m or 1h30m`);

  let topics: string[] = [];
  if (r.topics !== undefined) {
    if (!Array.isArray(r.topics) || r.topics.length > 30) throw new Error(`offering.yaml: ${where}.topics must be a list`);
    topics = r.topics.map((t, i) => shortText(t, `offering.yaml: ${where}.topics[${i}]`, 120)!);
  }

  const out: LiveSession = { at, startMs, endMs: startMs + minutes * 60_000, topics };
  if (r.zoom !== undefined) {
    if (r.zoom === null || typeof r.zoom !== "object" || Array.isArray(r.zoom)) throw new Error(`offering.yaml: ${where}.zoom must be a mapping`);
    const z = r.zoom as Record<string, unknown>;
    if (z.registration !== undefined && z.registration !== false) {
      if (z.registration !== true) throw new Error(`offering.yaml: ${where}.zoom.registration must be true or false`);
      if (z.url !== undefined || z.passcode !== undefined) {
        throw new Error(`offering.yaml: ${where}.zoom: with registration: true, leave out url and passcode (each student gets their own link)`);
      }
      const meetingId = normalizeMeetingId(z.meetingId);
      if (!meetingId) throw new Error(`offering.yaml: ${where}.zoom.meetingId must be the meeting's 9–12 digit ID`);
      out.zoomRegistration = { meetingId };
      return out;
    }
    const url = httpsUrl(z.url);
    if (!url) throw new Error(`offering.yaml: ${where}.zoom.url must be an https link`);
    const zoom: ZoomDetails = { url };
    const meetingId = shortText(z.meetingId, `offering.yaml: ${where}.zoom.meetingId`);
    const passcode = shortText(z.passcode, `offering.yaml: ${where}.zoom.passcode`);
    if (meetingId) zoom.meetingId = meetingId;
    if (passcode) zoom.passcode = passcode;
    out.zoom = zoom;
  }
  return out;
}

export function liveState(live: Pick<LiveSession, "startMs" | "endMs">, nowMs: number): LiveState {
  if (nowMs >= live.endMs) return "ended";
  return nowMs >= live.startMs ? "live" : "upcoming";
}

/** The same session without Zoom details: for anything that reaches the browser or the public page. */
export function withoutZoom<T extends { live?: LiveSession }>(mod: T): T {
  if (!mod.live?.zoom && !mod.live?.zoomRegistration) return mod;
  const { zoom: _zoom, zoomRegistration: _reg, ...live } = mod.live;
  return { ...mod, live };
}

/** "832 1234 5678" → "83212345678"; null unless 9–12 digits. */
export function normalizeMeetingId(raw: unknown): string | null {
  const v = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.replace(/[\s-]/g, "") : "";
  return /^\d{9,12}$/.test(v) ? v : null;
}

/** "83212345678" → "832 1234 5678", as Zoom shows it. */
export function formatMeetingId(id: string): string {
  return id.length === 11 ? `${id.slice(0, 3)} ${id.slice(3, 7)} ${id.slice(7)}` : id.length === 10 ? `${id.slice(0, 3)} ${id.slice(3, 6)} ${id.slice(6)}` : id;
}

/** US time zones shown next to each session (the audience of the first customer). */
export const SESSION_ZONES: readonly { label: string; timeZone: string }[] = [
  { label: "PT", timeZone: "America/Los_Angeles" },
  { label: "MT", timeZone: "America/Denver" },
  { label: "CT", timeZone: "America/Chicago" },
  { label: "ET", timeZone: "America/New_York" },
];

/** "Sat, Jun 20" in the first zone (the course's own). */
export function sessionDate(live: Pick<LiveSession, "startMs">, timeZone = SESSION_ZONES[0]!.timeZone): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(live.startMs);
}

/** "9:00–11:00 AM" (or "11:00 AM–1:00 PM") in one zone. */
export function sessionTimeRange(live: Pick<LiveSession, "startMs" | "endMs">, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const [a, b] = [fmt.format(live.startMs), fmt.format(live.endMs)];
  const ap = (s: string) => s.slice(-2);
  return ap(a) === ap(b) ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
}

/** The first session that hasn't ended, with its lesson; null when none is left. */
export function nextSession<M extends { slug: string; title: string; live?: LiveSession }>(
  modules: readonly M[],
  nowMs: number = Date.now()
): { module: M; live: LiveSession; state: LiveState } | null {
  let best: { module: M; live: LiveSession; state: LiveState } | null = null;
  for (const m of modules) {
    if (!m.live) continue;
    const state = liveState(m.live, nowMs);
    if (state === "ended") continue;
    if (!best || m.live.startMs < best.live.startMs) best = { module: m, live: m.live, state };
  }
  return best;
}

function icsDate(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** RFC 5545 text: escape \ ; , and newlines, then fold lines at 75 octets. */
function icsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function fold(line: string): string {
  // Fold at 75 octets, between whole code points (an emoji's surrogate pair or a Cyrillic letter's
  // bytes are never split). Continuation lines start with a space, which counts toward their 75.
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    if (bytes + n > 75) {
      out.push(cur);
      cur = " ";
      bytes = 1;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n");
}

export type CalendarSession = { moduleSlug: string; title: string; firstPage?: string; live: LiveSession };

/** The lesson page a session's calendar entry links back to. */
export function sessionPageUrl(siteOrigin: string, offeringSlug: string, s: Pick<CalendarSession, "firstPage">): string {
  return `${siteOrigin}/offerings/${offeringSlug}${s.firstPage ? `/${s.firstPage}` : ""}`;
}

/** The text of a calendar entry: topics, the Zoom details when given, the lesson link. */
export function sessionDescription(live: LiveSession, pageUrl: string, withZoom: boolean): string {
  const zoom = withZoom ? live.zoom : undefined;
  return [
    live.topics.length ? `Topics: ${live.topics.join(", ")}` : "",
    zoom ? `Zoom: ${zoom.url}` : "",
    zoom?.meetingId ? `Meeting ID: ${zoom.meetingId}` : "",
    zoom?.passcode ? `Passcode: ${zoom.passcode}` : "",
    `Lesson: ${pageUrl}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * "Add to Google Calendar": a link that opens Google Calendar with the event filled in (nothing is
 * stored until the person saves it). Zoom details only when `withZoom`, as in the .ics.
 */
export function googleCalendarUrl(input: { offeringSlug: string; offeringTitle: string; siteOrigin: string; session: CalendarSession; withZoom: boolean }): string {
  const { live } = input.session;
  const page = sessionPageUrl(input.siteOrigin, input.offeringSlug, input.session);
  const zoom = input.withZoom ? live.zoom : undefined;
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: `${input.offeringTitle}: ${input.session.title}`,
    dates: `${icsDate(live.startMs)}/${icsDate(live.endMs)}`,
    details: sessionDescription(live, page, input.withZoom),
    location: zoom ? zoom.url : page,
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/**
 * An .ics calendar with every session of an offering. Zoom details only when `withZoom` (enrolled
 * students and editors); the link back to the lesson always.
 */
export function sessionsCalendar(input: {
  offeringSlug: string;
  offeringTitle: string;
  siteOrigin: string;
  sessions: readonly CalendarSession[];
  withZoom: boolean;
  nowMs?: number;
  /** For a subscribed feed: how often calendar apps should fetch it again. */
  refreshHours?: number;
}): string {
  const stamp = icsDate(input.nowMs ?? Date.now());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//course-platform//live sessions//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(input.offeringTitle)}`];
  if (input.refreshHours) lines.push(`REFRESH-INTERVAL;VALUE=DURATION:PT${input.refreshHours}H`, `X-PUBLISHED-TTL:PT${input.refreshHours}H`);
  for (const s of input.sessions) {
    const page = sessionPageUrl(input.siteOrigin, input.offeringSlug, s);
    const zoom = input.withZoom ? s.live.zoom : undefined;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${input.offeringSlug}-${s.moduleSlug}@course-platform`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsDate(s.live.startMs)}`,
      `DTEND:${icsDate(s.live.endMs)}`,
      `SUMMARY:${icsText(`${input.offeringTitle}: ${s.title}`)}`,
      `DESCRIPTION:${icsText(sessionDescription(s.live, page, input.withZoom))}`,
      `URL:${zoom ? zoom.url : page}`,
      ...(zoom ? [`LOCATION:${icsText(zoom.url)}`] : []),
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
