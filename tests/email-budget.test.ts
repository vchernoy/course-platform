import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, it } from "node:test";
import { sendAlert } from "../lib/alerts";
import {
  budgetAllows,
  budgetConfig,
  emailBudgetStatus,
  recipientCount,
  recordReceivedEmail,
  resetEmailBudgetMemory,
  sendViaResend,
  type BudgetStore,
  type EmailPriority,
} from "../lib/email-budget";
import { sendQuestionEmail } from "../lib/question-email";
import { sendWelcomeEmail } from "../lib/welcome-email";
import { remindersDue, sendReminder } from "../lib/session-reminders";
import { parseLiveSession } from "../lib/live-sessions";

const NOW = Date.parse("2027-03-02T10:00:00.000Z");
const now = () => NOW;
const DAY = "ap:mail:20270302";
/** For call sites that take no clock: today's key. */
const TODAY = () => `ap:mail:${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;

function fakeRedis(initial: Record<string, number> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial));
  const calls: string[] = [];
  const store: BudgetStore = {
    incrby: (async (k: string, n: number) => {
      calls.push(`incrby ${k} ${n}`);
      const v = Number(values.get(k) ?? 0) + n;
      values.set(k, v);
      return v;
    }) as never,
    decrby: (async (k: string, n: number) => {
      calls.push(`decrby ${k} ${n}`);
      const v = Number(values.get(k) ?? 0) - n;
      values.set(k, v);
      return v;
    }) as never,
    expire: (async (k: string) => {
      calls.push(`expire ${k}`);
      return 1;
    }) as never,
    get: (async (k: string) => (values.has(k) ? values.get(k) : null)) as never,
    set: (async (k: string, v: unknown, o?: { nx?: boolean }) => {
      calls.push(`set ${k}`);
      if (o?.nx && values.has(k)) return null;
      values.set(k, v);
      return "OK";
    }) as never,
  };
  return { store, values, calls };
}

function failingRedis(): BudgetStore {
  const boom = (async () => {
    throw new Error("redis down");
  }) as never;
  return { incrby: boom, decrby: boom, expire: boom, get: boom, set: boom };
}

type Call = { url: string; body: Record<string, unknown> };
function recorder(status = 200, body = "{}") {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { calls, f, resend: () => calls.filter((c) => c.url === "https://api.resend.com/emails") };
}

const SLACK = "https://hooks.slack.com/services/T000/B000/xyz";
const ALERT_ENV = { ALERTS_SLACK_WEBHOOK_URL: SLACK, RESEND_API_KEY: "re_x", ALERTS_EMAIL_TO: "owner@example.com" };
const mail = (to: string[] = ["a@example.com"], extra: Record<string, unknown> = {}) => ({ from: "x@example.com", to, subject: "s", text: "t", ...extra });

async function send(priority: EmailPriority, count: number, opts: { to?: string[]; env?: Record<string, string>; f?: typeof fetch; store?: BudgetStore | null } = {}) {
  const r = fakeRedis({ [DAY]: count });
  const rec = recorder();
  const res = await sendViaResend(mail(opts.to), { apiKey: "re_x", priority, env: opts.env ?? {}, fetch: opts.f ?? rec.f, store: opts.store === undefined ? r.store : opts.store, now });
  return { res, r, rec };
}

describe("email budget (Resend daily limit)", () => {
  beforeEach(() => resetEmailBudgetMemory());

  it("config: defaults 100/80, 'none' and '0' turn the gate off, the warn level follows the limit", () => {
    assert.deepEqual(budgetConfig({}), { limit: 100, warnAt: 80 });
    assert.deepEqual(budgetConfig({ RESEND_DAILY_LIMIT: "none" }).limit, null);
    assert.deepEqual(budgetConfig({ RESEND_DAILY_LIMIT: "0" }).limit, null);
    assert.deepEqual(budgetConfig({ RESEND_DAILY_LIMIT: "200" }), { limit: 200, warnAt: 160 });
    assert.deepEqual(budgetConfig({ RESEND_DAILY_LIMIT: "100", RESEND_WARN_AT: "70" }), { limit: 100, warnAt: 70 });
    assert.deepEqual(budgetConfig({ RESEND_DAILY_LIMIT: "50", RESEND_WARN_AT: "80" }), { limit: 50, warnAt: 50 });
  });

  it("tiers at 79/80/89/90/99/100 per priority", () => {
    const c = budgetConfig({});
    const table: [number, boolean, boolean, boolean][] = [
      // count, low, normal, essential
      [79, true, true, true],
      [80, false, true, true],
      [89, false, true, true],
      [90, false, false, true],
      [99, false, false, true],
      [100, false, false, false],
    ];
    for (const [count, low, normal, essential] of table) {
      assert.equal(budgetAllows("low", count, 1, c), low, `low at ${count}`);
      assert.equal(budgetAllows("normal", count, 1, c), normal, `normal at ${count}`);
      assert.equal(budgetAllows("essential", count, 1, c), essential, `essential at ${count}`);
    }
  });

  it("the same tiers through sendViaResend, with Redis", async () => {
    for (const [count, priority, sent] of [
      [79, "low", true],
      [80, "low", false],
      [89, "normal", true],
      [90, "normal", false],
      [99, "essential", true],
      [100, "essential", false],
    ] as const) {
      const { res, r, rec } = await send(priority, count);
      assert.equal(res !== "skipped-budget", sent, `${priority} at ${count}`);
      assert.equal(rec.resend().length, sent ? 1 : 0);
      assert.equal(r.values.get(DAY), sent ? count + 1 : count);
    }
  });

  it("counts every To/CC/BCC recipient; a batch must fit entirely", async () => {
    assert.equal(recipientCount({ to: ["a@example.com", "b@example.com"], cc: "c@example.com", bcc: ["d@example.com"] }), 4);
    // 78 + 3 = 81 > 80: a low batch of three is skipped as a whole, a batch of two fits.
    assert.equal((await send("low", 78, { to: ["a@example.com", "b@example.com", "c@example.com"] })).res, "skipped-budget");
    const two = await send("low", 78, { to: ["a@example.com", "b@example.com"] });
    assert.notEqual(two.res, "skipped-budget");
    assert.equal(two.r.values.get(DAY), 80);
    assert.equal((await send("essential", 98, { to: ["a@example.com", "b@example.com", "c@example.com"] })).res, "skipped-budget");
  });

  it("counts only emails Resend accepted", async () => {
    const r = fakeRedis();
    const bad = recorder(500);
    const res = await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: bad.f, store: r.store, now });
    assert.ok(res !== "skipped-budget" && res.status === 500);
    assert.equal(r.values.get(DAY), 0);
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    await assert.rejects(sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: boom, store: r.store, now }));
    assert.equal(r.values.get(DAY), 0);
    const ok = recorder();
    await sendViaResend(mail(["a@example.com", "b@example.com"]), { apiKey: "k", priority: "low", env: {}, fetch: ok.f, store: r.store, now });
    assert.equal(r.values.get(DAY), 2);
    assert.ok(r.calls.some((c) => c === `expire ${DAY}`));
  });

  it("a 429 quota answer exhausts the day: later sends skip at once, and the limit alert goes out once", async () => {
    const r = fakeRedis({ [DAY]: 12 });
    const refused = recorder(429, JSON.stringify({ name: "daily_quota_exceeded", statusCode: 429 }));
    const res = await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: ALERT_ENV, fetch: refused.f, store: r.store, now });
    assert.ok(res !== "skipped-budget" && res.status === 429);
    assert.equal(r.values.get(`${DAY}:full`), 1);
    assert.equal(r.values.get(`${DAY}:limit`), 1);
    // The alert: Slack and an essential email (refused too here), no addresses.
    const slack = refused.calls.filter((c) => c.url === SLACK);
    assert.equal(slack.length, 1);
    assert.match(String(slack[0]!.body.text), /Resend: 12 of 100 emails sent today \(UTC\)/);
    const ok = recorder();
    assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: ALERT_ENV, fetch: ok.f, store: r.store, now }), "skipped-budget");
    assert.equal(ok.calls.length, 0);
    const status = await emailBudgetStatus({ env: {}, store: r.store, now });
    assert.equal(status.exhausted, true);
  });

  it("Resend's per-second rate limit (429 rate_limit_exceeded) doesn't exhaust the day", async () => {
    const r = fakeRedis();
    const limited = recorder(429, JSON.stringify({ name: "rate_limit_exceeded" }));
    await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: limited.f, store: r.store, now });
    assert.equal(r.values.has(`${DAY}:full`), false);
  });

  it("one warn alert per day when the count reaches 80, with the agreed text and no addresses", async () => {
    const r = fakeRedis({ [DAY]: 78 });
    const rec = recorder();
    for (let i = 0; i < 4; i++) await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: ALERT_ENV, fetch: rec.f, store: r.store, now });
    const slack = rec.calls.filter((c) => c.url === SLACK);
    assert.equal(slack.length, 1);
    const text = String(slack[0]!.body.text);
    assert.match(text, /Resend: 80 of 100 emails sent today \(UTC\)\. Low-priority emails \(team notifications\) are now skipped; upgrade Resend to Pro to lift the daily limit\./);
    assert.doesNotMatch(text, /a@example\.com/);
    // 4 sends + the alert email (essential, counted, no second alert).
    assert.equal(r.values.get(DAY), 83);
    const alertMail = rec.resend().find((c) => (c.body.to as string[])[0] === "owner@example.com")!;
    assert.match(String(alertMail.body.text), /Low-priority emails/);
  });

  it("a Redis error never blocks sending: the in-process counter takes over", async () => {
    const rec = recorder();
    const res = await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: rec.f, store: failingRedis(), now });
    assert.ok(res !== "skipped-budget" && res.ok);
    assert.equal(rec.resend().length, 1);
    assert.equal((await emailBudgetStatus({ env: {}, store: null, now })).count, 1);
  });

  it("without Redis: counted on this instance, and gated by that count", async () => {
    const rec = recorder();
    for (let i = 0; i < 80; i++) await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: recorder().f, store: null, now });
    assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: rec.f, store: null, now }), "skipped-budget");
    assert.notEqual(await sendViaResend(mail(), { apiKey: "k", priority: "normal", env: {}, fetch: rec.f, store: null, now }), "skipped-budget");
    const status = await emailBudgetStatus({ env: {}, store: null, now });
    assert.deepEqual([status.count, status.shared], [81, false]);
  });

  it("received emails never hold back an essential email; low and normal ones count them", async () => {
    const r = fakeRedis({ [DAY]: 3 });
    for (let i = 0; i < 100; i++) await recordReceivedEmail({ store: r.store, now });
    assert.equal(r.values.get(DAY), 3);
    assert.equal(r.values.get(`${DAY}:in`), 100);
    assert.ok(r.calls.includes(`expire ${DAY}:in`));
    const rec = recorder();
    const o = (priority: EmailPriority) => ({ apiKey: "k", priority, env: {}, fetch: rec.f, store: r.store, now });
    assert.equal(await sendViaResend(mail(), o("low")), "skipped-budget");
    assert.equal(await sendViaResend(mail(), o("normal")), "skipped-budget");
    assert.notEqual(await sendViaResend(mail(), o("essential")), "skipped-budget");
    assert.equal(rec.resend().length, 1);
    const status = await emailBudgetStatus({ env: {}, store: r.store, now });
    assert.deepEqual([status.count, status.received], [4, 100]);
    // The sent emails alone still stop at the limit.
    r.values.set(DAY, 100);
    assert.equal(await sendViaResend(mail(), o("essential")), "skipped-budget");
  });

  it("received emails: the same tiers for sent and received together, and one warn alert with both numbers", async () => {
    const c = budgetConfig({});
    assert.deepEqual([budgetAllows("low", 40, 1, c, 39), budgetAllows("low", 40, 1, c, 40)], [true, false]);
    assert.deepEqual([budgetAllows("normal", 40, 1, c, 49), budgetAllows("normal", 40, 1, c, 50)], [true, false]);
    assert.deepEqual([budgetAllows("essential", 99, 1, c, 500), budgetAllows("essential", 100, 1, c, 0)], [true, false]);
    const r = fakeRedis({ [DAY]: 20, [`${DAY}:in`]: 70 });
    const rec = recorder();
    // Received emails brought the day past the warn level: the owner hears it from the first skipped email.
    for (let i = 0; i < 3; i++) assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "low", env: ALERT_ENV, fetch: rec.f, store: r.store, now }), "skipped-budget");
    const slack = rec.calls.filter((x) => x.url === SLACK);
    assert.equal(slack.length, 1);
    assert.match(String(slack[0]!.body.text), /Resend: 20 emails sent and 70 received today \(UTC\), of 100 in total\. Low-priority emails/);
  });

  it("received emails without Redis, or while it fails, are counted on this instance", async () => {
    await recordReceivedEmail({ store: null, now });
    await recordReceivedEmail({ store: failingRedis(), now });
    const status = await emailBudgetStatus({ env: {}, store: null, now });
    assert.deepEqual([status.count, status.received], [0, 2]);
  });

  it("idempotent replays (same Idempotency-Key) neither use budget nor are blocked at the cap; the first send counts", async () => {
    const r = fakeRedis({ [DAY]: 88 });
    const rec = recorder();
    const opts = (key: string) => ({ apiKey: "k", priority: "normal" as const, env: {}, fetch: rec.f, store: r.store, now, headers: { "idempotency-key": key } });
    assert.notEqual(await sendViaResend(mail(), opts("reminder-a")), "skipped-budget");
    assert.notEqual(await sendViaResend(mail(), opts("reminder-b")), "skipped-budget");
    assert.equal(r.values.get(DAY), 90);
    // Keys are stored hashed, with an expiry.
    assert.ok([...r.values.keys()].some((k) => /^ap:mail:idem:[0-9a-f]{64}$/.test(k)));
    assert.ok(![...r.values.keys()].some((k) => k.includes("reminder-a")));
    // A rerun: replays go to Resend (which returns the earlier result) at the cap, uncounted.
    assert.notEqual(await sendViaResend(mail(), opts("reminder-a")), "skipped-budget");
    assert.notEqual(await sendViaResend(mail(), opts("reminder-b")), "skipped-budget");
    assert.equal(r.values.get(DAY), 90);
    assert.equal(rec.resend().length, 4);
    // A new key at the cap is still gated.
    assert.equal(await sendViaResend(mail(), opts("reminder-c")), "skipped-budget");
    // A failed send records no key: its retry counts.
    const bad = recorder(500);
    await sendViaResend(mail(), { ...opts("reminder-d"), fetch: bad.f, priority: "essential" });
    await sendViaResend(mail(), { ...opts("reminder-d"), priority: "essential" });
    assert.equal(r.values.get(DAY), 91);
  });

  it("idempotent replays without Redis: remembered on this instance", async () => {
    const rec = recorder();
    const opts = { apiKey: "k", priority: "low" as const, env: {}, fetch: rec.f, store: null, now, headers: { "Idempotency-Key": "x-1" } };
    await sendViaResend(mail(), opts);
    await sendViaResend(mail(), opts);
    assert.equal((await emailBudgetStatus({ env: {}, store: null, now })).count, 1);
  });

  it("a reminders rerun reaches people not yet sent without counting the others again", async () => {
    const live = parseLiveSession({ at: "2027-03-03T06:00:00Z", topics: [] }, "m");
    const [r] = remindersDue([{ slug: "c", title: "C", liveReminders: true, modules: [{ slug: "m", title: "M", live, lessons: [] }] }], live.startMs - 20 * 3600_000);
    const store = fakeRedis({ [DAY]: 87 });
    const o = { apiKey: "k", siteOrigin: "https://x", fetch: recorder().f, pauseMs: 0, env: {}, store: store.store, now };
    assert.deepEqual(await sendReminder(r!, ["a@mail.net", "b@mail.net"], { from: "a", replyTo: "b" }, o), { sent: 2, failed: 0, skipped: 0, budget: 0 });
    assert.deepEqual(await sendReminder(r!, ["a@mail.net", "b@mail.net", "c@mail.net"], { from: "a", replyTo: "b" }, o), { sent: 3, failed: 0, skipped: 0, budget: 0 });
    assert.equal(store.values.get(DAY), 90);
  });

  it("limit 'none': nothing is skipped, the count is still kept", async () => {
    for (const env of [{ RESEND_DAILY_LIMIT: "none" }, { RESEND_DAILY_LIMIT: "0" }]) {
      const { res, r } = await send("low", 500, { env });
      assert.notEqual(res, "skipped-budget");
      assert.equal(r.values.get(DAY), 501);
    }
  });
});

describe("email budget: the real Redis client when Redis is unreachable", () => {
  beforeEach(() => resetEmailBudgetMemory());
  const input = { record: { email: "pat@example.com", offering: "c", until: undefined }, offeringTitle: "C", siteOrigin: "https://x", modules: [], nowMs: NOW };
  const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  const redis = (url: string) => ({ KV_REST_API_URL: url, KV_REST_API_TOKEN: "t" });
  /** Like the real fetch: refuses once the caller has given up. */
  const resend = () => {
    const sent: string[] = [];
    const f = (async (_url: string, init: RequestInit) => {
      init.signal?.throwIfAborted();
      sent.push(String(init.body));
      return new Response("{}");
    }) as unknown as typeof fetch;
    return { sent, f };
  };

  /** A welcome email (8 s for everything) and an email alert (4 s) both go out, well within their limits. */
  async function bothGoOut(url: string) {
    const rec = resend();
    const started = performance.now();
    assert.equal(await sendWelcomeEmail("acme", input, { env: { RESEND_API_KEY: "re_x", ...redis(url) }, fetch: rec.f }), "sent");
    const welcomeMs = performance.now() - started;
    const alerted = await sendAlert({ title: "t" }, { env: { RESEND_API_KEY: "re_x", ALERTS_EMAIL_TO: "owner@example.com", ...redis(url) }, fetch: rec.f });
    const alertMs = performance.now() - started - welcomeMs;
    assert.deepEqual(alerted, ["email"]);
    assert.equal(rec.sent.length, 2);
    assert.ok(welcomeMs < 3000 && alertMs < 3000, `welcome ${Math.round(welcomeMs)} ms, alert ${Math.round(alertMs)} ms`);
    // Counted on this instance meanwhile.
    assert.equal((await emailBudgetStatus({ env: {}, store: null })).count, 2);
  }

  it("never answers: the emails still go out in time", async () => {
    const server = createServer(() => undefined);
    try {
      await bothGoOut(await listen(server));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("refuses connections: the emails still go out in time", async () => {
    const server = createServer();
    const url = await listen(server);
    await new Promise((resolve) => server.close(resolve));
    await bothGoOut(url);
  });

  it("answers slowly: all the Redis calls of one send share one time limit", async () => {
    const slow = fakeRedis({ [TODAY()]: 5 });
    const late = <T extends (...a: never[]) => Promise<unknown>>(f: T) => (async (...a: never[]) => (await new Promise((r) => setTimeout(r, 700)), f(...a))) as never;
    const store: BudgetStore = { get: late(slow.store.get), incrby: late(slow.store.incrby), decrby: late(slow.store.decrby), expire: late(slow.store.expire), set: late(slow.store.set) };
    const rec = resend();
    const started = performance.now();
    assert.equal(await sendWelcomeEmail("acme", input, { env: { RESEND_API_KEY: "re_x" }, fetch: rec.f, store }), "sent");
    assert.equal(rec.sent.length, 1);
    assert.ok(performance.now() - started < 2500);
  });

  it("answers slowly: what was reserved for an email that wasn't sent is still given back", async () => {
    const r = fakeRedis({ [DAY]: 80 });
    const late = <T extends (...a: never[]) => Promise<unknown>>(f: T) => (async (...a: never[]) => (await new Promise((done) => setTimeout(done, 450)), f(...a))) as never;
    const store: BudgetStore = { get: late(r.store.get), incrby: late(r.store.incrby), decrby: late(r.store.decrby), expire: late(r.store.expire), set: late(r.store.set) };
    assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: recorder().f, store, now }), "skipped-budget");
    assert.equal(r.values.get(DAY), 80);
  });

  it("Redis back during a failed send: what was counted in memory isn't taken off Redis", async () => {
    const r = fakeRedis({ [DAY]: 5 });
    let down = true;
    const flaky = <T extends (...a: never[]) => Promise<unknown>>(f: T) => (async (...a: never[]) => {
      if (down) throw new Error("redis down");
      return f(...a);
    }) as never;
    const store: BudgetStore = { get: flaky(r.store.get), incrby: flaky(r.store.incrby), decrby: flaky(r.store.decrby), expire: flaky(r.store.expire), set: flaky(r.store.set) };
    const refuses = (async () => ((down = false), new Response("{}", { status: 500 }))) as unknown as typeof fetch;
    const res = await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: {}, fetch: refuses, store, now });
    assert.equal((res as Response).status, 500);
    assert.equal(r.values.get(DAY), 5);
    assert.equal((await emailBudgetStatus({ env: {}, store: null, now })).count, 0);
  });

  it("a quota refusal marks the day in Redis, also when Redis was away or too slow for the count", async () => {
    const quota = () => new Response(JSON.stringify({ name: "daily_quota_exceeded" }), { status: 429 });
    for (const away of ["down", "slow"] as const) {
      resetEmailBudgetMemory();
      const r = fakeRedis({ [DAY]: 5 });
      let is: "down" | "slow" | "back" = away;
      const wrap = <T extends (...a: never[]) => Promise<unknown>>(f: T) => (async (...a: never[]) => {
        if (is === "down") throw new Error("redis down");
        if (is === "slow") await new Promise(() => undefined); // no answer: uses up the send's Redis time
        return f(...a);
      }) as never;
      const store: BudgetStore = { get: wrap(r.store.get), incrby: wrap(r.store.incrby), decrby: wrap(r.store.decrby), expire: wrap(r.store.expire), set: wrap(r.store.set) };
      const refuses = (async () => ((is = "back"), quota())) as unknown as typeof fetch;
      await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: {}, fetch: refuses, store, now });
      assert.equal(r.values.get(`${DAY}:full`), 1, away);
      assert.equal(r.values.get(DAY), 5, away);
      // Another instance skips at once.
      resetEmailBudgetMemory();
      assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "essential", env: {}, fetch: recorder().f, store: r.store, now }), "skipped-budget");
    }
  });

  it("a count Redis accepted is used even when setting its expiry fails", async () => {
    const r = fakeRedis({ [DAY]: 80 });
    const store: BudgetStore = { ...r.store, expire: failingRedis().expire };
    assert.equal(await sendViaResend(mail(), { apiKey: "k", priority: "low", env: {}, fetch: recorder().f, store, now }), "skipped-budget");
    assert.equal(r.values.get(DAY), 80);
  });
});

describe("email budget: each call site's priority", () => {
  beforeEach(() => resetEmailBudgetMemory());
  const env = { RESEND_API_KEY: "re_x" };

  it("welcome email is essential (goes at 99, not at 100)", async () => {
    const input = { record: { email: "pat@example.com", offering: "c", until: undefined }, offeringTitle: "C", siteOrigin: "https://x", modules: [], nowMs: NOW };
    for (const [count, expected] of [
      [99, "sent"],
      [100, "skipped-budget"],
    ] as const) {
      const r = fakeRedis({ [TODAY()]: count });
      assert.equal(await sendWelcomeEmail("acme", input, { env, fetch: recorder().f, store: r.store }), expected);
    }
  });

  it("Help/contact team notifications are low by default; replies to students pass essential", async () => {
    const today = TODAY();
    const m = { to: ["owner@example.com"], replyTo: "pat@example.com", subject: "s", text: "t", html: "h" };
    assert.equal(await sendQuestionEmail("acme", m, { env, fetch: recorder().f, store: fakeRedis({ [today]: 79 }).store }), "sent");
    assert.equal(await sendQuestionEmail("acme", m, { env, fetch: recorder().f, store: fakeRedis({ [today]: 80 }).store }), "skipped-budget");
    assert.equal(await sendQuestionEmail("acme", m, { env, fetch: recorder().f, store: fakeRedis({ [today]: 99 }).store, priority: "essential" }), "sent");
  });

  it("session reminders are normal: sent at 89, the rest counted as budget at 90", async () => {
    const live = parseLiveSession({ at: "2027-03-03T06:00:00Z", topics: [] }, "m");
    const [r] = remindersDue([{ slug: "c", title: "C", liveReminders: true, modules: [{ slug: "m", title: "M", live, lessons: [] }] }], live.startMs - 20 * 3600_000);
    assert.ok(r);
    const store = fakeRedis({ [DAY]: 88 }).store;
    const res = await sendReminder(r, ["a@mail.net", "b@mail.net", "c@mail.net", "d@mail.net"], { from: "a", replyTo: "b" }, { apiKey: "k", siteOrigin: "https://x", fetch: recorder().f, pauseMs: 0, env: {}, store, now });
    assert.deepEqual(res, { sent: 2, failed: 0, skipped: 0, budget: 2 });
  });

  it("other email alerts are low: skipped from 80, Slack still goes", async () => {
    const rec = recorder();
    const sent = await sendAlert({ title: "Payment not recorded" }, { env: ALERT_ENV, fetch: rec.f, store: fakeRedis({ [TODAY()]: 80 }).store });
    assert.deepEqual(sent, ["slack"]);
    assert.equal(rec.resend().length, 0);
  });
});
