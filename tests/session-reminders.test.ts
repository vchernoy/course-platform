import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseLiveSession } from "../lib/live-sessions";
import { composeReminder, isUndeliverable, reminderRecipients, remindersDue, sendReminder } from "../lib/session-reminders";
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

  it("one email per person, batches of 100, idempotent per session", async () => {
    const [r] = remindersDue([offering(true)], NOW);
    const calls: { body: { to: string[] }[]; key: string }[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["idempotency-key"]! });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const people = Array.from({ length: 150 }, (_, i) => `p${i}@mail.net`);
    const res = await sendReminder(r!, people, { from: "A <a@activepress.app>", replyTo: "s@activepress.app" }, { apiKey: "re_x", siteOrigin: "https://x", fetch: f });
    assert.deepEqual(res, { sent: 150, failed: 0 });
    assert.deepEqual(calls.map((c) => c.body.length), [100, 50]);
    assert.ok(calls.every((c) => c.body.every((e) => e.to.length === 1)));
    assert.notEqual(calls[0]!.key, calls[1]!.key);
    const bad = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    assert.deepEqual(await sendReminder(r!, people.slice(0, 3), { from: "a", replyTo: "b" }, { apiKey: "k", siteOrigin: "https://x", fetch: bad }), { sent: 0, failed: 3 });
  });

  it("offering.yaml: liveReminders is a boolean", () => {
    const base = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    assert.equal(validateOfferingContent({ ...base, liveReminders: true }).liveReminders, true);
    assert.equal(validateOfferingContent(base).liveReminders, undefined);
    assert.throws(() => validateOfferingContent({ ...base, liveReminders: "yes" }), /liveReminders/);
  });
});
