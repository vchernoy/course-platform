import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import yaml from "yaml";
import { LiveSessionCard } from "../components/course/LiveSessionCard";
import { LocalTime } from "../components/LocalTime";
import fs from "node:fs";
import path from "node:path";
import {
  liveState,
  withoutZoom,
  nextSession,
  parseLiveSession,
  parseSessionDuration,
  sessionDate,
  sessionTimeRange,
  sessionsCalendar,
} from "../lib/live-sessions";
import { modulesForLanding, offeringForViewer } from "../lib/offering-release";
import { validateOfferingContent } from "../lib/offerings";

const ZOOM = { url: "https://zoom.us/j/111", meetingId: "111 222 333", passcode: "abc123" };
const live = parseLiveSession({ at: "2027-06-20T09:00:00-07:00", duration: "2h", topics: ["Robo-advisors", "Tax Harvesting"], zoom: ZOOM }, "lessons[0].live");

describe("live sessions: offering.yaml", () => {
  it("parses a session; duration defaults to 2h", () => {
    assert.equal(live.startMs, Date.parse("2027-06-20T16:00:00Z"));
    assert.equal(live.endMs - live.startMs, 2 * 3600_000);
    assert.deepEqual(live.topics, ["Robo-advisors", "Tax Harvesting"]);
    assert.deepEqual(live.zoom, { url: "https://zoom.us/j/111", meetingId: "111 222 333", passcode: "abc123" });
    const d = parseLiveSession({ at: "2027-06-20T09:00:00-07:00" }, "x");
    assert.equal(d.endMs - d.startMs, 120 * 60_000);
    assert.deepEqual([parseSessionDuration("90m"), parseSessionDuration("1h30m"), parseSessionDuration("1h 30m"), parseSessionDuration("2h"), parseSessionDuration("0m"), parseSessionDuration("soon")], [90, 90, 90, 120, null, null]);
  });

  it("rejects mistakes with a message that names the field", () => {
    assert.throws(() => parseLiveSession({ at: "2027-06-20" }, "lessons[1].live"), /lessons\[1\]\.live\.at .*offset/);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00" }, "l"), /offset/);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { url: "http://zoom.us/j/1" } }, "l"), /zoom\.url must be an https link/);
    // Zoom registration (#68): a meeting ID only; no shared link or passcode.
    const reg = parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { registration: true, meetingId: "832 1234 5678" } }, "l");
    assert.deepEqual(reg.zoomRegistration, { meetingId: "83212345678" });
    assert.equal(reg.zoom, undefined);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { registration: true, meetingId: "83212345678", url: "https://zoom.us/j/1" } }, "l"), /leave out url and passcode/);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { registration: true, meetingId: "12" } }, "l"), /9–12 digit/);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { registration: "yes", meetingId: "83212345678" } }, "l"), /true or false/);
    assert.equal(withoutZoom({ live: reg }).live!.zoomRegistration, undefined);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", zoom: { url: "javascript:alert(1)" } }, "l"), /https/);
    assert.throws(() => parseLiveSession({ at: "2027-06-20T09:00:00Z", duration: "all day" }, "l"), /duration/);
  });

  it("shows the time in PT, MT, CT and ET", () => {
    assert.equal(sessionDate(live), "Sun, Jun 20");
    assert.equal(sessionTimeRange(live, "America/Los_Angeles"), "9:00–11:00 AM");
    assert.equal(sessionTimeRange(live, "America/Chicago"), "11:00 AM–1:00 PM");
    assert.equal(sessionTimeRange(live, "America/New_York"), "12:00–2:00 PM");
  });

  it("is upcoming, then live, then ended; the next session skips ended ones", () => {
    assert.equal(liveState(live, live.startMs - 1), "upcoming");
    assert.equal(liveState(live, live.startMs), "live");
    assert.equal(liveState(live, live.endMs), "ended");
    const later = parseLiveSession({ at: "2027-06-27T09:00:00-07:00" }, "x");
    const mods = [{ slug: "l8", title: "L8", live }, { slug: "l9", title: "L9", live: later }, { slug: "x", title: "X" }];
    assert.equal(nextSession(mods, live.startMs - 1)?.module.slug, "l8");
    assert.equal(nextSession(mods, live.endMs + 1)?.module.slug, "l9");
    assert.equal(nextSession(mods, later.endMs + 1), null);
  });
});

describe("live sessions: Zoom details stay on the server", () => {
  const offering = validateOfferingContent(
    yaml.parse(`title: T
format: course
visibility: public
opensBeforeLive: 1h
lessons:
  - slug: l1
    title: L1
    opensAt: 2020-01-01
    live: { at: "2027-06-13T09:00:00-07:00", zoom: { url: "https://zoom.us/j/111", passcode: secret1 } }
    pages: [{ slug: p1, title: P1 }]
  - slug: l2
    title: L2
    live: { at: "2027-06-20T09:00:00-07:00", zoom: { url: "https://zoom.us/j/222", passcode: secret2 } }
    pages: [{ slug: p2, title: P2 }]
`)
  );

  it("the raw offering has them; the viewer offering and the public syllabus don't", () => {
    assert.equal(offering.modules[1]!.live?.zoom?.passcode, "secret2");
    for (const showUnreleased of [true, false]) {
      const json = JSON.stringify(offeringForViewer(offering, { showUnreleased, nowMs: Date.parse("2027-07-01T00:00:00Z") }));
      assert.ok(!json.includes("secret") && !json.includes("zoom.us"), json);
    }
    const landing = JSON.stringify(modulesForLanding(offering));
    assert.ok(!landing.includes("secret") && !landing.includes("zoom.us"));
    assert.match(landing, /"topics"/);
  });

  it("opensBeforeLive opens a lesson 1h before its session; an explicit opensAt wins", () => {
    assert.equal(offering.modules[0]!.opensAt, "2020-01-01");
    assert.equal(offering.modules[1]!.opensAt, "2027-06-20T15:00:00.000Z");
    assert.throws(() => validateOfferingContent({ title: "T", format: "course", opensBeforeLive: "a while", lessons: [{ slug: "a", title: "A", pages: [{ slug: "p", title: "P" }] }] }), /opensBeforeLive/);
  });

  it("the card shows Zoom only when given", () => {
    const withZoom = renderToStaticMarkup(createElement(LiveSessionCard, { live, state: "upcoming" }));
    assert.match(withZoom, /Join on Zoom/);
    assert.match(withZoom, /abc123/);
    const { zoom: _z, ...noZoom } = live;
    const without = renderToStaticMarkup(createElement(LiveSessionCard, { live: noZoom, state: "live" }));
    assert.doesNotMatch(without, /Join on Zoom|zoom\.us|abc123/);
    assert.match(without, /Live now/);
    assert.match(without, /Robo-advisors/);
  });
});

describe("live sessions: calendar", () => {
  const input = {
    offeringSlug: "c",
    offeringTitle: "Investing, for beginners; part 1",
    siteOrigin: "https://site.test",
    sessions: [{ moduleSlug: "l8", title: "Lesson 8 · Target date funds and robo-advisors (a long title to fold)", firstPage: "l8-overview", live }],
    nowMs: Date.parse("2027-01-01T00:00:00Z"),
  };

  it("one event per session, escaped and folded; Zoom only when allowed", () => {
    const ics = sessionsCalendar({ ...input, withZoom: true });
    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /DTSTART:20270620T160000Z\r\nDTEND:20270620T180000Z/);
    assert.ok(ics.includes("X-WR-CALNAME:Investing\\, for beginners\\; part 1"));
    assert.ok(ics.includes("abc123"));
    for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75, line);
    // Emoji and Cyrillic at fold boundaries stay whole (no split surrogates, no U+FFFD).
    const fancy = sessionsCalendar({ ...input, withZoom: false, sessions: [{ ...input.sessions[0]!, title: `${"x".repeat(40)}😀 Урок 8 — фонды 😀😀😀 ${"y".repeat(60)}` }] });
    assert.ok(!Buffer.from(fancy, "utf8").toString("utf8").includes("\uFFFD"));
    assert.ok(fancy.replace(/\r\n /g, "").includes(`${"x".repeat(40)}😀 Урок 8 — фонды 😀😀😀`));
    for (const line of fancy.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75, line);
    const pub = sessionsCalendar({ ...input, withZoom: false });
    assert.doesNotMatch(pub, /zoom\.us|abc123/);
    assert.match(pub.replace(/\r\n /g, ""), /URL:https:\/\/site\.test\/offerings\/c\/l8-overview/);
  });
});

describe("live sessions: rendering details", () => {
  it("'your time' is left to the browser: the server renders a placeholder, never its own zone", () => {
    const html = renderToStaticMarkup(createElement(LocalTime, { startMs: live.startMs, endMs: live.endMs }));
    assert.match(html, /^<span data-local-time="[^"]*">…<\/span>$/);
  });

  it("course routes have no dot in their path, so Clerk middleware runs for them (calendar included)", () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [path.join(dir, e.name), ...walk(path.join(dir, e.name))] : []));
    const dirs = walk(path.join(process.cwd(), "app", "offerings")).map((d) => path.relative(process.cwd(), d));
    assert.ok(dirs.some((d) => d.endsWith(path.join("[offeringSlug]", "calendar"))), dirs.join(", "));
    for (const d of dirs) assert.ok(!path.basename(d).includes("."), d);
  });
});
