import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveSessionCard } from "../components/course/LiveSessionCard";
import { calendarFeedSecret, feedUrls, signFeedToken, verifyFeedToken } from "../lib/calendar-feed";
import { googleCalendarUrl, parseLiveSession, sessionDescription, sessionsCalendar } from "../lib/live-sessions";

const ZOOM = { url: "https://zoom.us/j/111", meetingId: "111 222 333", passcode: "abc123" };
const live = parseLiveSession({ at: "2027-06-20T09:00:00-07:00", duration: "2h", topics: ["Robo-advisors"], zoom: ZOOM }, "l");
const session = { moduleSlug: "lesson-08", title: "Lesson 8", firstPage: "lesson-08-intro", live };
const USER = "user_2abcDEF345ghiJKL678mnoPQR90";

describe("add to calendar", () => {
  it("Google Calendar link: title, UTC times, lesson link; Zoom only when asked", () => {
    const base = { offeringSlug: "basics", offeringTitle: "Investing", siteOrigin: "https://activepress.app", session };
    const u = new URL(googleCalendarUrl({ ...base, withZoom: true }));
    assert.equal(u.origin + u.pathname, "https://calendar.google.com/calendar/render");
    assert.equal(u.searchParams.get("action"), "TEMPLATE");
    assert.equal(u.searchParams.get("text"), "Investing: Lesson 8");
    assert.equal(u.searchParams.get("dates"), "20270620T160000Z/20270620T180000Z");
    assert.match(u.searchParams.get("details")!, /Passcode: abc123/);
    assert.match(u.searchParams.get("details")!, /Lesson: https:\/\/activepress\.app\/offerings\/basics\/lesson-08-intro/);
    assert.equal(u.searchParams.get("location"), ZOOM.url);
    const plain = new URL(googleCalendarUrl({ ...base, withZoom: false }));
    assert.doesNotMatch(plain.searchParams.get("details")!, /zoom|Passcode/i);
    assert.equal(plain.searchParams.get("location"), "https://activepress.app/offerings/basics/lesson-08-intro");
  });

  it("the .ics and the Google link share one description", () => {
    const ics = sessionsCalendar({ offeringSlug: "basics", offeringTitle: "Investing", siteOrigin: "https://x.test", sessions: [session], withZoom: true, nowMs: 0 });
    assert.match(ics.replace(/\r\n /g, ""), /Meeting ID: 111 222 333/);
    assert.equal(sessionDescription(live, "https://x.test/p", false), "Topics: Robo-advisors\nLesson: https://x.test/p");
    const feed = sessionsCalendar({ offeringSlug: "basics", offeringTitle: "Investing", siteOrigin: "https://x.test", sessions: [session], withZoom: true, nowMs: 0, refreshHours: 6 });
    assert.match(feed, /REFRESH-INTERVAL;VALUE=DURATION:PT6H/);
    assert.doesNotMatch(ics, /REFRESH-INTERVAL/);
  });

  it("the card shows the links before the session, not while it is live", () => {
    const calendar = { googleUrl: "https://calendar.google.com/calendar/render?x=1", icsUrl: "/offerings/basics/calendar?lesson=lesson-08" };
    const before = renderToStaticMarkup(createElement(LiveSessionCard, { live, state: "upcoming", calendar }));
    assert.match(before, /data-add-to-calendar/);
    assert.match(before, /calendar\?lesson=lesson-08/);
    const during = renderToStaticMarkup(createElement(LiveSessionCard, { live, state: "live", calendar }));
    assert.doesNotMatch(during, /data-add-to-calendar/);
  });
});

describe("calendar subscription tokens", () => {
  const secret = "own:s3cret";
  it("round-trips for the same offering and user only", () => {
    const t = signFeedToken(secret, "basics", USER)!;
    assert.ok(!t.includes("@"));
    assert.equal(verifyFeedToken(secret, "basics", t), USER);
    assert.equal(verifyFeedToken(secret, "other", t), null);
    assert.equal(verifyFeedToken("own:else", "basics", t), null);
    assert.equal(verifyFeedToken(null, "basics", t), null);
    const forged = `user_2zzzzzzzzzzzzzzzzzzzzzzzzz9.${t.split(".")[1]}`;
    assert.equal(verifyFeedToken(secret, "basics", forged), null);
    assert.equal(verifyFeedToken(secret, "basics", "nonsense"), null);
    assert.equal(verifyFeedToken(secret, "basics", `${USER}.short`), null);
    assert.equal(signFeedToken(secret, "basics", "../etc"), null);
  });

  it("uses its own secret, else the Clerk key (domain-separated), else none", () => {
    assert.equal(calendarFeedSecret({ CALENDAR_FEED_SECRET: " a ", CLERK_SECRET_KEY: "b" }), "own:a");
    assert.equal(calendarFeedSecret({ CLERK_SECRET_KEY: "b" }), "clerk:b");
    assert.equal(calendarFeedSecret({}), null);
  });

  it("feed links: https, webcal and Google's add-by-URL", () => {
    const f = feedUrls("https://activepress.app", "basics", "user_x.sig");
    assert.equal(f.https, "https://activepress.app/api/calendar/basics/user_x.sig");
    assert.equal(f.webcal, "webcal://activepress.app/api/calendar/basics/user_x.sig");
    assert.equal(f.google, `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(f.webcal)}`);
  });
});
