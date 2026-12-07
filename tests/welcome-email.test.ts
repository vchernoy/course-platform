import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseLiveSession } from "../lib/live-sessions";
import { composeWelcomeEmail, sendWelcomeEmail, welcomeSender } from "../lib/welcome-email";

const live = parseLiveSession({ at: "2027-06-20T09:00:00-07:00", duration: "2h", zoom: { url: "https://zoom.us/j/999", passcode: "secret1" } }, "l");
const base = {
  record: { email: "buyer@example.com", name: "Anna Smith", offering: "basics", until: "2027-09-30" },
  offeringTitle: "Investing <Basics>",
  siteOrigin: "https://activepress.app",
  modules: [{ slug: "lesson-01", title: "Lesson 1", live }],
  nowMs: Date.parse("2027-06-01T00:00:00Z"),
};

describe("welcome email", () => {
  it("has the course link, sign-in hint, next session and access end, but no Zoom details", () => {
    const m = composeWelcomeEmail(base);
    assert.equal(m.subject, "You're enrolled: Investing <Basics>");
    assert.match(m.text, /^Hi Anna,/);
    assert.match(m.text, /https:\/\/activepress\.app\/offerings\/basics/);
    assert.match(m.text, /buyer@example\.com/);
    assert.match(m.text, /Next live session: Lesson 1, Sun, Jun 20/);
    assert.match(m.text, /9:00–11:00 AM PT/);
    assert.match(m.text, /until September 30, 2027/);
    assert.doesNotMatch(m.text + m.html, /zoom\.us|secret1/);
    assert.match(m.html, /Investing &lt;Basics&gt;/);
    assert.match(m.html, /<a href="https:\/\/activepress\.app\/offerings\/basics">/);
  });

  it("puts the owner's intro first; no session or end date when there are none", () => {
    const m = composeWelcomeEmail({ ...base, record: { email: "b@example.com", offering: "basics" }, modules: [], intro: "Привет!\n\nДо встречи." });
    assert.match(m.text, /^Hi,\n\nПривет!\n\nДо встречи\.\n\nYou're enrolled/);
    assert.doesNotMatch(m.text, /Next live session|access lasts/);
  });

  it("says access opens within about 15 minutes only for access given by hand", () => {
    assert.doesNotMatch(composeWelcomeEmail(base).text, /15 minutes/);
    const m = composeWelcomeEmail({ ...base, opensSoon: true });
    assert.match(m.text, /Sign in with this email[^\n]*\n\nYour access opens within about 15 minutes\./);
    assert.match(m.html, /Your access opens within about 15 minutes\./);
  });

  it("sender per customer, with defaults", () => {
    assert.deepEqual(welcomeSender("vchernoy", {}), { from: "ActivePress <hello@activepress.app>", replyTo: "support@activepress.app" });
    assert.deepEqual(welcomeSender("vchernoy", { EMAIL_FROM_VCHERNOY: "invest4every1 <hi@activepress.app>", EMAIL_REPLY_TO_VCHERNOY: "me@example.com" }), {
      from: "invest4every1 <hi@activepress.app>",
      replyTo: "me@example.com",
    });
  });

  it("sends through Resend only with a key, and never throws", async () => {
    assert.equal(await sendWelcomeEmail("vchernoy", base, { env: {} }), "disabled");
    let body: Record<string, unknown> = {};
    const ok = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    assert.equal(await sendWelcomeEmail("vchernoy", base, { env: { RESEND_API_KEY: "re_x" }, fetch: ok }), "sent");
    assert.deepEqual(body.to, ["buyer@example.com"]);
    assert.equal(body.reply_to, "support@activepress.app");
    const bad = (async () => new Response("no", { status: 422 })) as unknown as typeof fetch;
    assert.equal(await sendWelcomeEmail("vchernoy", base, { env: { RESEND_API_KEY: "re_x" }, fetch: bad }), "failed");
    const boom = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    assert.equal(await sendWelcomeEmail("vchernoy", base, { env: { RESEND_API_KEY: "re_x" }, fetch: boom }), "failed");
  });
});
