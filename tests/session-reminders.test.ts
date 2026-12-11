import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseLiveSession } from "../lib/live-sessions";
import { composeReminder, relativeDay, isUndeliverable, reminderRecipients, remindersDue, sendReminder } from "../lib/session-reminders";
import { validateOfferingContent } from "../lib/offerings";

const NOW = Date.parse("2027-06-19T16:00:00Z");
const at = (iso: string) => parseLiveSession({ at: iso, zoom: { url: "https://zoom.us/j/7", passcode: "pw" }, topics: ["ETFs"] }, "l");
const offering = (liveReminders: boolean) => ({
  slug: "basics",
  title: "Investing",
  liveReminders,
  modules: [
    { slug: "l1", title: "Lesson 1", live: at("2027-06-20T09:00:00-07:00"), lessons: [{ slug: "l1-intro" }] }, // 24 h later
    { slug: "l2", title: "Lesson 2", live: at("2027-06-19T20:00:00Z"), lessons: [] }, // 4 h later: too soon
    { slug: "l3", title: "Lesson 3", live: at("2027-06-21T09:00:00Z"), lessons: [] }, // 41 h later: next run
    { slug: "l4", title: "Lesson 4", draft: true, live: at("2027-06-20T10:00:00Z"), lessons: [] },
  ],
});

describe("session reminders", () => {
  it("picks sessions 12–36 h ahead of opted-in offerings, drafts left out", () => {
    assert.deepEqual(remindersDue([offering(true)], NOW).map((r) => r.moduleSlug), ["l1"]);
    assert.deepEqual(remindersDue([offering(false)], NOW), []);
    // A daily run covers each session once: the next day's run has l3, not l1.
    assert.deepEqual(remindersDue([offering(true)], NOW + 24 * 3600_000).map((r) => r.moduleSlug), ["l3"]);
  });

  it("says today or tomorrow by the calendar date in PT", () => {
    // The run at 16:00 UTC is 9 AM PDT on Jun 19.
    assert.equal(relativeDay(Date.parse("2027-06-20T04:00:00Z"), NOW), "today"); // 9 PM PDT Jun 19
    assert.equal(relativeDay(Date.parse("2027-06-20T16:00:00Z"), NOW), "tomorrow");
    assert.equal(relativeDay(Date.parse("2027-06-21T08:00:00Z"), NOW), "later"); // 1 AM PDT Jun 21
    const tonight = remindersDue([{ slug: "b", title: "B", liveReminders: true, modules: [{ slug: "m", title: "M", live: at("2027-06-19T21:00:00-07:00"), lessons: [{ slug: "p" }] }] }], NOW)[0]!;
    const m = composeReminder(tonight, "https://x");
    assert.match(m.subject, /^Today: /);
    assert.match(m.text, /is today, Sat, Jun 19\./);
  });

  it("links to a page students can open, else the offering overview", () => {
    const mod = (lessons: { slug: string; draft?: boolean; opensAt?: string }[]) => ({
      slug: "basics",
      title: "Investing",
      liveReminders: true,
      modules: [{ slug: "l1", title: "Lesson 1", live: at("2027-06-20T09:00:00-07:00"), lessons }],
    });
    assert.equal(remindersDue([mod([{ slug: "wip", draft: true }, { slug: "intro" }])], NOW)[0]!.firstPage, "intro");
    const later = remindersDue([mod([{ slug: "intro", opensAt: "2027-06-20T15:00:00Z" }])], NOW)[0]!;
    assert.equal(later.firstPage, undefined);
    assert.match(composeReminder(later, "https://activepress.app").text, /https:\/\/activepress\.app\/offerings\/basics\n/);
  });

  it("recipients: enrolled today, deliverable, each once", () => {
    const config = {
      students: [
        { email: "Anna@Gmail.com", offerings: ["basics"] },
        { email: "anna@gmail.com", offerings: ["basics"] },
        { email: "old@mail.net", offerings: ["basics"], until: { basics: "2027-06-18" } },
        { email: "student1@example.com", offerings: ["basics"] },
        { email: "other@mail.net", offerings: ["other"] },
      ],
    };
    assert.deepEqual(reminderRecipients(config, "basics", NOW), ["anna@gmail.com"]);
    assert.ok(isUndeliverable("qa@example.org") && isUndeliverable("x@foo.test") && !isUndeliverable("x@gmail.com"));
  });

  it("the email has times, topics and the lesson link, never Zoom", () => {
    const [r] = remindersDue([offering(true)], NOW);
    const m = composeReminder(r!, "https://activepress.app");
    assert.equal(m.subject, "Tomorrow: Lesson 1 · Investing");
    assert.match(m.text, /9:00–11:00 AM PT/);
    assert.match(m.text, /Topics: ETFs/);
    assert.match(m.text, /https:\/\/activepress\.app\/offerings\/basics\/l1-intro/);
    assert.doesNotMatch(m.text + m.html, /zoom\.us|pw\b/);
  });

  it("one email and one key per person; a rerun reuses the keys, a new student gets a new one", async () => {
    const [r] = remindersDue([offering(true)], NOW);
    const calls: { url: string; to: string[]; key: string }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, to: JSON.parse(String(init.body)).to, key: (init.headers as Record<string, string>)["idempotency-key"]! });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const sender = { from: "A <a@activepress.app>", replyTo: "s@activepress.app" };
    const opts = { apiKey: "re_x", siteOrigin: "https://x", fetch: f, pauseMs: 0 };
    assert.deepEqual(await sendReminder(r!, ["b@mail.net", "c@mail.net"], sender, opts), { sent: 2, failed: 0, skipped: 0, budget: 0 });
    assert.ok(calls.every((c) => c.url === "https://api.resend.com/emails" && c.to.length === 1));
    assert.notEqual(calls[0]!.key, calls[1]!.key);
    assert.doesNotMatch(calls.map((c) => c.key).join(" "), /@/);
    // Rerun after a new enrollment: the same keys for b and c (Resend skips them), a new one for a.
    await sendReminder(r!, ["a@mail.net", "b@mail.net", "c@mail.net"], sender, opts);
    const key = (to: string, from: number) => calls.slice(from).find((c) => c.to[0] === to)!.key;
    assert.equal(key("b@mail.net", 2), calls[0]!.key);
    assert.equal(key("c@mail.net", 2), calls[1]!.key);
    assert.ok(![calls[0]!.key, calls[1]!.key].includes(key("a@mail.net", 2)));
    const bad = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    assert.deepEqual(await sendReminder(r!, ["a@mail.net", "b@mail.net", "c@mail.net"], sender, { ...opts, fetch: bad }), { sent: 0, failed: 3, skipped: 0, budget: 0 });
  });

  it("stops at the deadline and reports the rest", async () => {
    const [r] = remindersDue([offering(true)], NOW);
    let t = 0;
    const f = (async () => {
      t += 1000;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const people = ["a@mail.net", "b@mail.net", "c@mail.net", "d@mail.net"];
    const res = await sendReminder(r!, people, { from: "a", replyTo: "b" }, { apiKey: "k", siteOrigin: "https://x", fetch: f, pauseMs: 0, deadlineMs: 2500, now: () => t });
    assert.deepEqual(res, { sent: 3, failed: 0, skipped: 1, budget: 0 });
    // A request that hangs is aborted by the deadline, not left running past it.
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    const start = Date.now();
    const stalled = await sendReminder(r!, ["a@mail.net"], { from: "a", replyTo: "b" }, { apiKey: "k", siteOrigin: "https://x", fetch: hang, pauseMs: 0, deadlineMs: start + 50 });
    assert.deepEqual(stalled, { sent: 0, failed: 1, skipped: 0, budget: 0 });
    assert.ok(Date.now() - start < 2000);
  });

  it("offering.yaml: liveReminders is a boolean", () => {
    const base = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    assert.equal(validateOfferingContent({ ...base, liveReminders: true }).liveReminders, true);
    assert.equal(validateOfferingContent(base).liveReminders, undefined);
    assert.throws(() => validateOfferingContent({ ...base, liveReminders: "yes" }), /liveReminders/);
  });
});
