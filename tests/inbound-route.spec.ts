/**
 * POST /api/inbound-email (#203) end to end: the signed Resend webhook, the email fetched from the
 * Received emails API (a mocked fetch), who may answer which conversation, and that the effect is
 * the same as a reply on the site. Anything refused is forwarded to the customer's mailbox, never
 * written to a thread.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { questionId } from "@/lib/questions";

const QID = questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 1);
const CID = questionId("unverified:visitor@example.com", "2027-03-02T10:00:00.000Z", 1);
const WEBHOOK_KEY = Buffer.from("webhook-secret-bytes");

const state = vi.hoisted(() => ({
  writable: true,
  writeThrows: false,
  throttle: "ok" as "ok" | "limit" | "unavailable",
  questions: [] as Record<string, unknown>[],
  contacts: [] as Record<string, unknown>[],
  log: [] as string[],
  replies: [] as Record<string, unknown>[],
  statuses: [] as Record<string, unknown>[],
  redis: new Map<string, string | number>(),
  sent: [] as Record<string, unknown>[],
  received: {} as Record<string, Record<string, unknown>>,
  fetchFails: false,
  sendFails: false,
  /** Idempotency keys Resend accepted: a repeat sends nothing new. */
  idemKeys: new Set<string>(),
  /** Resend refuses emails to this address. */
  failTo: null as string | null,
  /** pushLive never returns (the function killed midway). */
  hangLive: false,
  inSource: { question: null as Record<string, unknown> | null | "throw", contact: null as Record<string, unknown> | null | "throw" },
  sourceReads: [] as string[],
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    async set(k: string, v: string, o?: { nx?: boolean }) {
      if (o?.nx && state.redis.has(k)) return null;
      state.redis.set(k, v);
      return "OK";
    }
    async del(k: string) {
      return state.redis.delete(k) ? 1 : 0;
    }
    async incr(k: string) {
      const n = Number(state.redis.get(k) ?? 0) + 1;
      state.redis.set(k, n);
      return n;
    }
    async get(k: string) {
      return state.redis.get(k) ?? null;
    }
    async incrby(k: string, by: number) {
      const n = Number(state.redis.get(k) ?? 0) + by;
      state.redis.set(k, n);
      return n;
    }
    async decrby(k: string, by: number) {
      const n = Number(state.redis.get(k) ?? 0) - by;
      state.redis.set(k, n);
      return n;
    }
    async decr(k: string) {
      const n = Number(state.redis.get(k) ?? 0) - 1;
      state.redis.set(k, n);
      return n;
    }
    async expire() {
      return 1;
    }
  },
}));
vi.mock("@/lib/authz", () => ({
  canAccessOffering: (e: string, slug: string) => e === "pat@example.com" && slug === "course",
  canEditOffering: (e: string, slug: string) => e === "course-owner@example.com" && slug === "course",
  offeringOpenNow: () => true,
}));
vi.mock("@/lib/admin-auth", () => ({
  canAdminMutateOffering: (e: string | undefined, slug: string) => e === "course-owner@example.com" && slug === "course",
  canAdminMutateSite: (e: string | undefined, site: string) => e === "site-editor@example.com" && site === "promo",
}));
vi.mock("@/lib/content-roots", () => ({
  customerOfOffering: (s: string) => (s === "course" ? "acme" : null),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
}));
vi.mock("@/lib/enrollment-writer", async () => ({
  enrollmentsWritable: () => state.writable,
  countFilesWithPrefix: async () => 0,
  writeReply: async (_c: string, kind: string, r: Record<string, unknown>) => {
    if (state.writeThrows) throw new Error("GitHub refused the record (HTTP 500)");
    const reply = { ...r, id: (await import("@/lib/replies")).replyId(String(r.at), 1) };
    state.log.push(`write ${kind}`);
    state.replies.push(reply);
    return reply;
  },
  questionInSource: async (_c: string, offering: string, id: string) => {
    state.sourceReads.push(`question ${offering}/${id}`);
    if (state.inSource.question === "throw") throw new Error("GitHub: could not read (HTTP 502)");
    return state.inSource.question;
  },
  contactMessageInSource: async (_c: string, site: string, id: string) => {
    state.sourceReads.push(`contact ${site}/${id}`);
    if (state.inSource.contact === "throw") throw new Error("GitHub: could not read (HTTP 502)");
    return state.inSource.contact;
  },
  // Create-only by path (the id and the time), like the real writer: a repeat is "exists".
  writeQuestionStatus: async (_c: string, e: Record<string, unknown>) => statusOnce(e),
  writeContactStatus: async (_c: string, e: Record<string, unknown>) => statusOnce(e),
}));
vi.mock("@/lib/live-store", () => ({
  pushLive: async (list: string) => {
    if (state.hangLive) await new Promise(() => undefined);
    state.log.push(`live ${list}`);
    return true;
  },
  liveStore: () => null,
}));
vi.mock("@/lib/threads", () => ({ questionsNow: async () => state.questions, contactMessagesNow: async () => state.contacts }));
vi.mock("@/lib/offerings", () => ({
  listOfferingSlugs: () => ["course"],
  loadOffering: (s: string) => {
    if (s !== "course") throw new Error("no offering");
    return { slug: s, title: "Investing Basics", help: undefined };
  },
}));
vi.mock("@/lib/sites", () => ({ listSiteSlugs: () => ["promo"], loadSite: () => ({ title: "Promo site" }) }));
vi.mock("@/lib/admins", async (orig) => ({
  ...(await orig<typeof import("@/lib/admins")>()),
  loadAdminsForCustomer: () => ({
    admins: [
      { email: "course-owner@example.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course" } }] },
      { email: "site-owner@example.com", assignments: [{ role: "owner", scope: { type: "site", slug: "promo" } }] },
    ],
  }),
}));
vi.mock("@/lib/question-throttle", () => ({
  questionThrottleState: async () => state.throttle,
  releaseQuestionThrottle: async () => undefined,
}));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert: async () => undefined }));

function statusOnce(e: Record<string, unknown>): "created" | "exists" {
  if (state.statuses.some((x) => x.id === e.id && x.at === e.at)) return "exists";
  state.statuses.push(e);
  return "created";
}

import { POST } from "@/app/api/inbound-email/route";
import { threadAddress, inboundConfig, type ThreadRef } from "@/lib/inbound-email";
import { resetEmailBudgetMemory } from "@/lib/email-budget";
import { clearInboundMemory } from "@/lib/inbound-handle";

const ENV = {
  INBOUND_EMAIL_DOMAIN: "in.example.com",
  RESEND_WEBHOOK_SECRET: "whsec_" + WEBHOOK_KEY.toString("base64"),
  RESEND_API_KEY: "re_test",
  REFERRAL_SECRET: "test-secret",
  KV_REST_API_URL: "https://redis.example.com",
  KV_REST_API_TOKEN: "token",
  EMAIL_FROM_ACME: "Acme <hello@send.example.com>",
  EMAIL_REPLY_TO_ACME: "Acme support <support@example.com>",
};

const address = (ref: Omit<ThreadRef, "customer">) => threadAddress(inboundConfig()!, { customer: "acme", ...ref });
const STUDENT_Q = () => address({ kind: "question", scope: "course", id: QID, audience: "student" });
const TEAM_Q = () => address({ kind: "question", scope: "course", id: QID, audience: "team" });
const STUDENT_C = () => address({ kind: "contact", scope: "promo", id: CID, audience: "student" });
const TEAM_C = () => address({ kind: "contact", scope: "promo", id: CID, audience: "team" });

let n = 0;
/** A received email in the Resend API (by id) and the signed webhook that announces it. */
function email(over: Record<string, unknown>): string {
  const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  state.received[id] = {
    object: "email",
    id,
    from: "pat@example.com",
    to: [STUDENT_Q()],
    cc: [],
    bcc: [],
    received_for: [],
    subject: "Re: Reply to your question about Investing Basics",
    text: "Thanks! What about step 3?\n\nOn Tue, Mar 2, 2027 at 10:15 AM Acme <reply+x@in.example.com> wrote:\n> The course team replied.",
    html: null,
    headers: { from: "Pat <pat@example.com>", "mime-version": "1.0" },
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
    attachments: [],
    ...over,
  };
  return id;
}

function webhook(emailId: string, opts: { at?: number; secret?: Buffer; unsigned?: boolean; type?: string } = {}): Request {
  const body = JSON.stringify({ type: opts.type ?? "email.received", created_at: "2027-03-03T09:15:00.000Z", data: { email_id: emailId, from: "pat@example.com", to: [], subject: "x" } });
  const ts = String(opts.at ?? Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", opts.secret ?? WEBHOOK_KEY)
    .update(`msg_${emailId}.${ts}.${body}`)
    .digest("base64");
  const headers: Record<string, string> = { "content-type": "application/json", host: "site.example", "x-forwarded-proto": "https" };
  if (!opts.unsigned) Object.assign(headers, { "svix-id": `msg_${emailId}`, "svix-timestamp": ts, "svix-signature": `v1,${sig}` });
  return new Request("https://site.example/api/inbound-email", { method: "POST", headers, body });
}

async function post(req: Request): Promise<{ status: number; result: string }> {
  const res = await POST(req);
  const json = res.headers.get("content-type")?.includes("json") ? ((await res.json()) as { result: string }) : { result: await res.text() };
  return { status: res.status, result: json.result };
}

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  clearInboundMemory();
  resetEmailBudgetMemory();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(state, {
    writable: true,
    writeThrows: false,
    throttle: "ok",
    questions: [{ id: QID, offering: "course", topic: "material", email: "Pat@Example.com", message: "Why?", at: "2027-03-02T10:00:00.000Z", status: "answered" }],
    contacts: [{ id: CID, site: "promo", page: "index", name: "Sam", email: "visitor@example.com", verified: false, message: "Is it online?", at: "2027-03-02T10:00:00.000Z", status: "answered" }],
    log: [],
    replies: [],
    statuses: [],
    redis: new Map(),
    sent: [],
    received: {},
    fetchFails: false,
    sendFails: false,
    failTo: null,
    hangLive: false,
    idemKeys: new Set(),
    inSource: { question: null, contact: null },
    sourceReads: [],
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.resend.com/emails/receiving/")) {
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
      if (state.fetchFails) return new Response("down", { status: 503 });
      const got = state.received[decodeURIComponent(url.split("/").pop()!)];
      return got ? Response.json(got) : new Response("not found", { status: 404 });
    }
    if (url === "https://api.resend.com/emails" && init.method === "POST") {
      if (state.sendFails) return new Response("timeout", { status: 500 });
      if (state.failTo && (JSON.parse(String(init.body)) as { to: string[] }).to.includes(state.failTo)) return new Response("error", { status: 500 });
      const key = (init.headers as Record<string, string>)["Idempotency-Key"];
      if (key && state.idemKeys.has(key)) return Response.json({ id: "sent-1" });
      if (key) state.idemKeys.add(key);
      state.sent.push({ ...JSON.parse(String(init.body)), ...(key ? { idempotencyKey: key } : {}) });
      return Response.json({ id: "sent-1" });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the webhook itself", () => {
  it("404 until replies by email are set up", async () => {
    const req = webhook(email({}));
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "");
    expect((await post(req)).status).toBe(404);
    expect(state.log).toEqual([]);
  });

  it("401 when unsigned, signed with another secret, or signed too long ago; nothing read or written", async () => {
    const id = email({});
    expect((await post(webhook(id, { unsigned: true }))).status).toBe(401);
    expect((await post(webhook(id, { secret: Buffer.from("other") }))).status).toBe(401);
    expect((await post(webhook(id, { at: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(401);
    expect(state.log).toEqual([]);
    expect(state.sent).toEqual([]);
    expect(state.redis.size).toBe(0);
  });


  it("rejects a real oversized UTF-8 body even without an honest Content-Length and cancels reading", async () => {
    const MAX = 256 * 1024;
    const raw = '{"type":"unknown","text":"' + "Ж".repeat(MAX / 2) + '"}';
    const bytes = new TextEncoder().encode(raw);
    expect(raw.length).toBeLessThan(MAX);
    expect(bytes.length).toBeGreaterThan(MAX);
    for (const declared of [undefined, "1"]) {
      const seen = { reads: 0, cancelled: false };
      const parts = [bytes.slice(0, MAX), bytes.slice(MAX), new Uint8Array(10)];
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          const next = parts.shift();
          if (!next) return c.close();
          seen.reads++;
          c.enqueue(next);
        },
        cancel() { seen.cancelled = true; },
      }, { highWaterMark: 0 });
      const headers = declared === undefined ? {} : { "content-length": declared };
      const req = new Request("https://site.example/api/inbound-email", { method: "POST", body: stream, headers, duplex: "half" } as RequestInit);
      expect((await post(req)).status).toBe(413);
      expect(seen).toEqual({ reads: 2, cancelled: true });
    }
    expect(state.replies).toEqual([]);
    expect(state.sent).toEqual([]);
  });

  it("verifies a signed chunked body against the exact text, including whitespace and split UTF-8", async () => {
    const body = ' {"type":"unknown","text":"Ж"} ';
    const ts = String(Math.floor(Date.now() / 1000));
    const id = "msg_multibyte";
    const sig = createHmac("sha256", WEBHOOK_KEY).update(id + "." + ts + "." + body).digest("base64");
    const bytes = new TextEncoder().encode(body);
    const split = bytes.findIndex(b => b === 0xd0) + 1;
    const parts = [bytes.slice(0, split), bytes.slice(split)];
    const stream = new ReadableStream<Uint8Array>({ pull(c) { const next = parts.shift(); if (next) c.enqueue(next); else c.close(); } });
    const headers = { "svix-id": id, "svix-timestamp": ts, "svix-signature": "v1," + sig, "content-type": "application/json" };
    const req = new Request("https://site.example/api/inbound-email", { method: "POST", body: stream, headers, duplex: "half" } as RequestInit);
    expect(await post(req)).toEqual({ status: 200, result: "ignored" });
  });

  it("an interrupted body asks Resend to retry without processing a partial event", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(c) { c.error(new Error("connection reset")); },
    }, { highWaterMark: 0 });
    const req = new Request("https://site.example/api/inbound-email", { method: "POST", body, duplex: "half" } as RequestInit);
    expect((await post(req)).status).toBe(503);
    expect(state.replies).toEqual([]);
    expect(state.sent).toEqual([]);
  });

  it("other events are ignored", async () => {
    expect(await post(webhook(email({}), { type: "email.delivered" }))).toEqual({ status: 200, result: "ignored" });
  });
});

describe("the name in the From line (#400)", () => {
  it("is kept with the reply as a label; who may answer goes by the address alone", async () => {
    expect((await post(webhook(email({ from: '"Pat <b>Lee" <pat@example.com>', headers: {} })))).result).toBe("added");
    expect(state.replies[0]).not.toHaveProperty("name"); // not a plain From line: no name rather than a wrong one
    expect((await post(webhook(email({ from: '"Lee, Pat" <Pat@Example.com>' })))).result).toBe("added");
    expect(state.replies[1]).toMatchObject({ from: "student", name: "Lee, Pat" });
    // Another person's address under the asker's name is still another person.
    expect((await post(webhook(email({ from: "Pat Lee <stranger@example.com>" })))).result).toMatch(/^forwarded: sender/);
    expect((await post(webhook(email({ from: `${"x".repeat(300)} <pat@example.com>` })))).result).toBe("added");
    expect(state.replies[2]!.name).toBe("x".repeat(100));
    // Only the address in the API's field: the name is read from the header, when it is the same address.
    expect((await post(webhook(email({ headers: { from: "Pat <pat@example.com>" } })))).result).toBe("added");
    expect((await post(webhook(email({ headers: { from: "Mallory <other@example.com>" } })))).result).toBe("added");
    expect(state.replies.slice(3).map((r) => r.name)).toEqual(["Pat", undefined]);
  });
});

describe("a student's reply to the notification", () => {
  it("lands in the conversation like a reply on the Help page: stripped, via email, reopened, the team emailed", async () => {
    expect(await post(webhook(email({})))).toEqual({ status: 200, result: "added" });
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
    expect(state.replies[0]).toMatchObject({ parent: QID, scope: "course", from: "student", message: "Thanks! What about step 3?", via: "email" });
    expect(state.statuses[0]).toMatchObject({ id: QID, status: "new", by: "student" });
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["course-owner@example.com"]);
    expect(mail.from).toBe("Acme <hello@send.example.com>");
    // The team answers by replying: into the conversation, not to the student directly.
    expect(mail.reply_to).toBe(TEAM_Q());
  });

  it("a new buyer whose enrollment isn't deployed yet: a recent question waits (retry), an old one is refused", async () => {
    // new@example.com has no deployed access (the post-payment grant is a browser cookie).
    state.questions = [{ ...state.questions[0], email: "new@example.com", at: new Date(Date.now() - 3600_000).toISOString() }];
    const r = await post(webhook(email({ from: "new@example.com" })));
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(state.replies).toHaveLength(0);
    expect(state.sent).toHaveLength(0);
    state.questions = [{ ...state.questions[0], at: new Date(Date.now() - 3 * 86400_000).toISOString() }];
    expect((await post(webhook(email({ from: "new@example.com" })))).result).toMatch(/^forwarded: access/);
    expect(state.replies).toHaveLength(0);
  });

  it("is idempotent on the email id", async () => {
    const id = email({});
    expect((await post(webhook(id))).result).toBe("added");
    expect(await post(webhook(id))).toEqual({ status: 200, result: "duplicate" });
    expect(state.replies).toHaveLength(1);
    expect(state.sent).toHaveLength(1);
  });

  it("a failed write or an unreachable Resend asks for a retry, which then goes through once", async () => {
    const id = email({});
    state.writeThrows = true;
    expect((await post(webhook(id))).status).toBe(500);
    state.writeThrows = false;
    state.fetchFails = true;
    expect((await post(webhook(id))).status).toBe(502);
    state.fetchFails = false;
    expect((await post(webhook(id))).result).toBe("added");
    expect((await post(webhook(id))).result).toBe("duplicate");
    expect(state.replies).toHaveLength(1);
  });

  it("the HTML part when there's no text; attachments noted, not saved", async () => {
    const id = email({
      text: null,
      html: '<div>Here is my chart.</div><div class="gmail_quote">On Tue X wrote:<blockquote>old</blockquote></div>',
      attachments: [
        { id: "a1", filename: "chart.png", content_type: "image/png", content_disposition: "attachment" },
        { id: "a2", filename: "logo.png", content_type: "image/png", content_disposition: "inline" },
      ],
    });
    expect((await post(webhook(id))).result).toBe("added");
    expect(state.replies[0]!.message).toBe("Here is my chart.\n\n(attachments not saved)");
  });

  const forwarded = () => {
    expect(state.log).toEqual([]);
    expect(state.sent).toHaveLength(1);
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["support@example.com"]);
    return mail as { subject: string; text: string; reply_to: string };
  };

  it("from anyone else: forwarded to the customer's mailbox, flagged, never written", async () => {
    const r = await post(webhook(email({ from: "stranger@example.com", headers: {} })));
    expect(r.result).toMatch(/^forwarded: sender/);
    const mail = forwarded();
    expect(mail.text).toContain("unexpected sender");
    expect(mail.text).toContain("stranger@example.com");
    expect(mail.reply_to).toBe("stranger@example.com");
    expect(mail.subject).toMatch(/^\[Not added\]/);
  });

  it("the student's rules: links, too long, empty after the quote, closed, the day's limit", async () => {
    for (const [over, reason] of [
      [{ text: "See https://evil.example/x" }, "links"],
      [{ text: "x".repeat(4001) }, "long"],
      [{ text: "> only the quote" }, "empty"],
    ] as const) {
      state.sent = [];
      expect((await post(webhook(email(over)))).result).toMatch(new RegExp(`^forwarded: ${reason}`));
      forwarded();
    }
    state.sent = [];
    state.questions = [{ ...state.questions[0], status: "closed" }];
    expect((await post(webhook(email({}))))).toMatchObject({ result: expect.stringMatching(/^forwarded: closed/) });
    state.questions = [{ ...state.questions[0], status: "new" }];
    state.throttle = "limit";
    state.sent = [];
    expect((await post(webhook(email({}))))).toMatchObject({ result: expect.stringMatching(/^forwarded: limit/) });
    forwarded();
  });

  it("an unverified sender (no DKIM or DMARC pass) is forwarded, not trusted", async () => {
    expect((await post(webhook(email({ authentication: { spf: "pass", dkim: "fail", dmarc: "fail" } })))).result).toMatch(/^forwarded: unverified/);
    forwarded();
    state.sent = [];
    expect((await post(webhook(email({ authentication: null })))).result).toMatch(/^forwarded: unverified/);
  });

  it("DKIM of the sender's own domain is enough without a DMARC policy, not when DMARC fails", async () => {
    const as = (dkim: string, dmarc: string) => email({ authentication: { spf: "pass", dkim, dmarc } });
    for (const [dkim, dmarc] of [["pass", "gray"], ["pass", "unknown"], ["pass", "processing_failed"], ["pass", "pass"], ["gray", "pass"], ["fail", "pass"]] as const) {
      expect((await post(webhook(as(dkim, dmarc)))).result, `${dkim}/${dmarc}`).toBe("added");
    }
    for (const [dkim, dmarc] of [["pass", "fail"], ["gray", "gray"], ["fail", "gray"], ["unknown", "unknown"]] as const) {
      expect((await post(webhook(as(dkim, dmarc)))).result, `${dkim}/${dmarc}`).toMatch(/^forwarded: unverified/);
    }
  });

  it("the results are logged without the address, and only as the words Resend uses", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const id = email({ authentication: { spf: "gray", dkim: "pass", dmarc: "pat@example.com" } });
    await post(webhook(id));
    const lines = logged.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain(`[inbound] ${id}: spf=gray dkim=pass dmarc=none`);
    expect(lines.join("\n")).not.toContain("@");
  });

  it("an unverified html-only email is forwarded as text, also when its body is large", async () => {
    const html = `<p>Hello <b>team</b></p>${"<!--".repeat(40_000)}`;
    const started = Date.now();
    const r = await post(webhook(email({ text: null, html, authentication: { spf: "pass", dkim: "fail", dmarc: "fail" } })));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.result).toMatch(/^forwarded: unverified/);
    expect(forwarded().text).toContain("Hello team");
  });

  it("auto-replies, our own domain, and emails to no thread of ours are dropped without a forward", async () => {
    expect((await post(webhook(email({ headers: { "auto-submitted": "auto-replied" } })))).result).toBe("dropped: auto (auto-submitted)");
    expect((await post(webhook(email({ subject: "Out of office: back Monday" })))).result).toBe("dropped: auto (subject)");
    expect((await post(webhook(email({ from: "hello@send.example.com" })))).result).toBe("dropped: own sender");
    expect((await post(webhook(email({ from: "reply+abc@in.example.com" })))).result).toBe("dropped: own sender");
    expect((await post(webhook(email({ to: ["hello@in.example.com"] })))).result).toBe("dropped: no thread");
    const forged = STUDENT_Q().replace(/\+(.)/, (_m, c: string) => `+${c === "a" ? "b" : "a"}`);
    expect((await post(webhook(email({ to: [forged] })))).result).toBe("dropped: no thread");
    expect(state.log).toEqual([]);
    expect(state.sent).toEqual([]);
  });

  it("the student's address on the team's thread is refused (the token says who may answer)", async () => {
    expect((await post(webhook(email({ to: [TEAM_Q()] })))).result).toMatch(/^forwarded: sender/);
    forwarded();
  });

  it("the address may be in Cc, in any case", async () => {
    expect((await post(webhook(email({ to: ["someone@example.com"], cc: [`Acme <${STUDENT_Q().toUpperCase()}>`] })))).result).toBe("added");
  });
});

describe("the team's reply to a question email", () => {
  it("an admin of the course: recorded as theirs, answered, the student notified without the admin's address", async () => {
    const id = email({ from: "Course-Owner@Example.com", to: [TEAM_Q()], text: "See https://example.com/lesson-2\n\n-- \nCourse Owner", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
    expect(state.replies[0]).toMatchObject({ from: "team", by: "course-owner@example.com", message: "See https://example.com/lesson-2", via: "email" });
    expect(state.statuses[0]).toMatchObject({ status: "answered", by: "course-owner@example.com" });
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["Pat@Example.com"]);
    expect(mail.reply_to).toBe(STUDENT_Q());
    expect(JSON.stringify(mail)).not.toContain("course-owner");
  });

  it("an admin of another course or site is refused", async () => {
    expect((await post(webhook(email({ from: "site-editor@example.com", to: [TEAM_Q()], headers: {} })))).result).toMatch(/^forwarded: sender/);
    expect(state.log).toEqual([]);
  });
});

describe("contact messages", () => {
  it("the visitor's reply: recorded via email, reopened, the site's owners emailed with reply-to the thread", async () => {
    const id = email({ from: "visitor@example.com", to: [STUDENT_C()], text: "Great, and the price?\n\n> Yes, it's online.", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.log).toEqual(["write contact", "live contact:r", "live contact:st"]);
    expect(state.replies[0]).toMatchObject({ parent: CID, scope: "promo", from: "student", message: "Great, and the price?", via: "email" });
    expect(state.statuses[0]).toMatchObject({ id: CID, site: "promo", status: "new" });
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["site-owner@example.com"]);
    expect(mail.reply_to).toBe(TEAM_C());
    expect(String(mail.text)).toContain(`/admin/sites/promo/messages?show=all#c-${CID}`);
  });

  it("the site's team answers by email: the visitor gets the reply itself, reply-to the thread", async () => {
    const id = email({ from: "site-editor@example.com", to: [TEAM_C()], text: "Yes, from $100.", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.replies[0]).toMatchObject({ from: "team", by: "site-editor@example.com", via: "email" });
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["visitor@example.com"]);
    expect(mail.reply_to).toBe(STUDENT_C());
    expect(String(mail.text)).toContain("Yes, from $100.");
    expect(JSON.stringify(mail)).not.toContain("site-editor");
  });

  it("someone else on the visitor's thread is forwarded", async () => {
    expect((await post(webhook(email({ from: "pat@example.com", to: [STUDENT_C()] })))).result).toMatch(/^forwarded: sender/);
    expect(state.log).toEqual([]);
  });
});

describe("forwards are limited", () => {
  it("at most 30 a day per customer, then dropped", async () => {
    for (let i = 0; i < 30; i++) expect((await post(webhook(email({ from: "stranger@example.com", headers: {} })))).result).toMatch(/^forwarded/);
    expect((await post(webhook(email({ from: "stranger@example.com", headers: {} })))).result).toBe("dropped: sender, forward limit");
    expect(state.sent).toHaveLength(30);
  });
});

describe("a conversation not deployed yet (no Redis copy)", () => {
  const Q = () => ({ id: QID, offering: "course", topic: "material", email: "pat@example.com", message: "Why?", at: "2027-03-02T10:00:00.000Z" });
  const C = () => ({ id: CID, site: "promo", page: "index", email: "visitor@example.com", verified: false, message: "Is it online?", at: "2027-03-02T10:00:00.000Z" });

  it("is read from the users source and the reply is added", async () => {
    state.questions = [];
    state.inSource.question = Q();
    const id = email({ from: "course-owner@example.com", to: [TEAM_Q()], text: "Answer", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.sourceReads).toEqual([`question course/${QID}`]);
    expect(state.replies[0]).toMatchObject({ parent: QID, from: "team", via: "email" });
    state.contacts = [];
    state.inSource.contact = C();
    expect((await post(webhook(email({ from: "visitor@example.com", to: [STUDENT_C()], text: "Thanks", headers: {} }))))).toEqual({ status: 200, result: "added" });
    expect(state.sourceReads).toContain(`contact promo/${CID}`);
  });

  it("the source unreadable: a retry, not a forward; truly absent: forwarded as missing", async () => {
    state.questions = [];
    state.inSource.question = "throw";
    const id = email({});
    expect((await post(webhook(id))).status).toBe(500);
    expect(state.sent).toEqual([]);
    expect(state.log).toEqual([]);
    // The retry isn't taken for a duplicate.
    state.inSource.question = Q();
    expect((await post(webhook(id))).result).toBe("added");
    state.inSource.question = null;
    state.sent = [];
    expect((await post(webhook(email({}))))).toMatchObject({ status: 200, result: expect.stringMatching(/^forwarded: missing/) });
    state.contacts = [];
    state.inSource.contact = "throw";
    expect((await post(webhook(email({ from: "visitor@example.com", to: [STUDENT_C()] })))).status).toBe(500);
  });
});

describe("a forward that fails to send", () => {
  it("is retried, and the failed try doesn't use up the day's forwards", async () => {
    const id = email({ from: "stranger@example.com", headers: {} });
    state.sendFails = true;
    expect(await post(webhook(id))).toEqual({ status: 502, result: "forward failed: sender" });
    const day = new Date().toISOString().slice(0, 10);
    expect(state.redis.get(`ap:inbound:fwd:acme:${day}`)).toBe(0);
    state.sendFails = false;
    expect((await post(webhook(id))).result).toMatch(/^forwarded: sender/);
    expect(state.redis.get(`ap:inbound:fwd:acme:${day}`)).toBe(1);
    expect(await post(webhook(id))).toEqual({ status: 200, result: "duplicate" });
  });
});

describe("the daily email budget (lib/email-budget.ts)", () => {
  const day = () => new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const used = () => Number(state.redis.get(`ap:mail:${day()}`) ?? 0);
  const received = () => Number(state.redis.get(`ap:mail:${day()}:in`) ?? 0);

  it("each received email counts once: not again on a duplicate or on a retry", async () => {
    const id = email({});
    state.writeThrows = true;
    expect((await post(webhook(id))).status).toBe(500);
    expect([received(), used()]).toEqual([1, 0]); // nothing sent
    state.writeThrows = false;
    expect((await post(webhook(id))).result).toBe("added");
    expect([received(), used()]).toEqual([1, 1]); // + the team's email, not the received one again
    expect((await post(webhook(id))).result).toBe("duplicate");
    expect([received(), used()]).toEqual([1, 1]);
    // An unsigned request counts nothing.
    expect((await post(webhook(email({}), { unsigned: true }))).status).toBe(401);
    expect([received(), used()]).toEqual([1, 1]);
  });

  it("near the limit: replies to students still go (essential), team emails are skipped, forwards retried later", async () => {
    vi.stubEnv("RESEND_DAILY_LIMIT", "10");
    vi.stubEnv("RESEND_WARN_AT", "1");
    state.redis.set(`ap:mail:${day()}`, 5);
    // A team reply by email: recorded, and the student's notification goes (essential).
    expect((await post(webhook(email({ from: "course-owner@example.com", to: [TEAM_Q()], text: "Answer", headers: {} }))))).toEqual({ status: 200, result: "added" });
    expect(state.sent.map((m) => m.to)).toEqual([["Pat@Example.com"]]);
    // A student's reply: recorded; the team's email (low) is skipped for the budget.
    expect((await post(webhook(email({}))))).toEqual({ status: 200, result: "added" });
    expect(state.replies).toHaveLength(2);
    expect(state.sent).toHaveLength(1);
    // A forward (normal) over its cap: 503 so Resend retries; it holds no forward allowance.
    const id = email({ from: "stranger@example.com", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 503, result: "forward skipped for the email budget: sender" });
    expect(state.redis.get(`ap:inbound:fwd:acme:${new Date().toISOString().slice(0, 10)}`)).toBe(0);
    expect(state.sent).toHaveLength(1);
    // Next day's budget (here: no limit): the retry forwards it.
    vi.stubEnv("RESEND_DAILY_LIMIT", "none");
    expect((await post(webhook(id))).result).toMatch(/^forwarded: sender/);
    expect(state.sent.at(-1)!.to).toEqual(["support@example.com"]);
  });
});

describe("a visitor's follow-up on a message about a course", () => {
  it("goes to the course's Help recipients with a link to the course's Questions page, not the site inbox", async () => {
    state.contacts = [{ ...state.contacts[0], offering: "course" }];
    const id = email({ from: "visitor@example.com", to: [STUDENT_C()], text: "And the price?", headers: {} });
    expect((await post(webhook(id))).result).toBe("added");
    const mail = state.sent[0]!;
    expect(mail.to).toEqual(["course-owner@example.com"]);
    expect(String(mail.text)).toContain(`https://site.example/admin/offerings/course/questions?show=all#c-${CID}`);
    expect(String(mail.text) + String(mail.html)).not.toContain("/admin/sites/");
  });
});

describe("a delivery that dies midway (a lease, not a permanent seen marker)", () => {
  it("another delivery meanwhile is asked to retry; after the lease runs out the retry finishes without recording twice", async () => {
    const id = email({});
    state.hangLive = true;
    void POST(webhook(id)); // never finishes: the function killed after writing the reply
    await vi.waitFor(() => expect(state.replies).toHaveLength(1));
    expect(JSON.parse(String(state.redis.get(`ap:inbound:handled:${id}`)))).toMatchObject({ what: "recorded", reply: { id: state.replies[0]!.id } });
    expect(state.redis.has(`ap:inbound:seen:${id}`)).toBe(false);
    // Killed before the status and the team's email.
    expect(state.statuses).toEqual([]);
    expect(state.sent).toEqual([]);
    state.hangLive = false;
    expect(await post(webhook(id))).toEqual({ status: 503, result: "in progress" });
    state.redis.delete(`ap:inbound:lease:${id}`); // LEASE_SECONDS later
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added (finished after a retry)" });
    // The rest done once, with the first try's reply: no second reply.
    expect(state.replies).toHaveLength(1);
    expect(state.statuses).toEqual([expect.objectContaining({ id: QID, status: "new", at: state.replies[0]!.at })]);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.to).toEqual(["course-owner@example.com"]);
    expect(await post(webhook(id))).toEqual({ status: 200, result: "duplicate" });
    expect(state.redis.has(`ap:inbound:lease:${id}`)).toBe(false);
  });

  it("a forward already sent isn't sent again on a retry", async () => {
    const id = email({ from: "stranger@example.com", headers: {} });
    state.redis.set(`ap:inbound:handled:${id}`, JSON.stringify({ what: "forwarded" }));
    expect(await post(webhook(id))).toEqual({ status: 200, result: "forwarded (already, before a retry)" });
    expect(state.sent).toEqual([]);
  });

  it("the seven-day marker is set only after handling finished", async () => {
    const id = email({});
    state.writeThrows = true;
    expect((await post(webhook(id))).status).toBe(500);
    expect(state.redis.has(`ap:inbound:seen:${id}`)).toBe(false);
    expect(state.redis.has(`ap:inbound:lease:${id}`)).toBe(false);
    state.writeThrows = false;
    expect((await post(webhook(id))).result).toBe("added");
    expect(state.redis.get(`ap:inbound:seen:${id}`)).toBe("1");
  });
});

describe("a team reply by email whose email to the visitor fails", () => {
  it("is recorded once, acknowledged, and the admin who wrote it is told to email it again", async () => {
    state.failTo = "visitor@example.com";
    const id = email({ from: "site-editor@example.com", to: [TEAM_C()], text: "Yes, from $100.", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.replies).toHaveLength(1);
    expect(state.sent.map((m) => m.to)).toEqual([["site-editor@example.com"]]);
    const notice = state.sent[0]!;
    expect(String(notice.subject)).toContain("saved but not emailed to visitor@example.com");
    expect(String(notice.text)).toContain(`https://site.example/admin/sites/promo/messages?show=all#c-${CID}`);
    expect(String(notice.text)).toContain("Email it again");
    expect(await post(webhook(id))).toEqual({ status: 200, result: "duplicate" });
    expect(state.replies).toHaveLength(1);
  });
});

describe("a customer sending from its own domain", () => {
  it("drops only the platform's sending address; a team member on the same domain is processed", async () => {
    vi.stubEnv("EMAIL_FROM_ACME", "Acme Courses <hello@example.com>");
    expect((await post(webhook(email({ from: "hello@example.com", to: [TEAM_Q()], headers: {} }))))).toEqual({ status: 200, result: "dropped: own sender" });
    expect(state.log).toEqual([]);
    const id = email({ from: "course-owner@example.com", to: [TEAM_Q()], text: "Answer", headers: {} });
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added" });
    expect(state.replies[0]).toMatchObject({ from: "team", by: "course-owner@example.com" });
    // And a student on that domain too.
    expect((await post(webhook(email({}))))).toEqual({ status: 200, result: "added" });
  });
});

describe("a team answer to a contact message, killed after the write", () => {
  it("the retry sends the visitor's email (or the undelivered notice) exactly once", async () => {
    const id = email({ from: "site-editor@example.com", to: [TEAM_C()], text: "Yes, from $100.", headers: {} });
    state.hangLive = true;
    void POST(webhook(id));
    await vi.waitFor(() => expect(state.replies).toHaveLength(1));
    state.hangLive = false;
    state.redis.delete(`ap:inbound:lease:${id}`);
    expect(await post(webhook(id))).toEqual({ status: 200, result: "added (finished after a retry)" });
    expect(state.replies).toHaveLength(1);
    expect(state.statuses).toEqual([expect.objectContaining({ id: CID, status: "answered" })]);
    expect(state.sent.map((m) => m.to)).toEqual([["visitor@example.com"]]);
    expect(state.sent[0]!.idempotencyKey).toBe(`contact-reply:contact:promo:${CID}:${state.replies[0]!.id}`);
  });

  it("killed after the emails went out but before it was marked done: nothing is sent or written twice", async () => {
    const id = email({ from: "site-editor@example.com", to: [TEAM_C()], text: "Yes, from $100.", headers: {} });
    state.failTo = "visitor@example.com";
    expect((await post(webhook(id))).result).toBe("added");
    expect(state.sent.map((m) => m.to)).toEqual([["site-editor@example.com"]]); // the undelivered notice
    state.redis.delete(`ap:inbound:seen:${id}`); // as if the run died before finishing
    expect((await post(webhook(id))).result).toBe("added (finished after a retry)");
    expect(state.replies).toHaveLength(1);
    expect(state.statuses).toHaveLength(1);
    expect(state.sent).toHaveLength(1); // the notice's idempotency key: Resend sends it once
  });

  it("a forward killed before it was marked done is sent once (idempotency key from the email id)", async () => {
    const id = email({ from: "stranger@example.com", headers: {} });
    expect((await post(webhook(id))).result).toMatch(/^forwarded/);
    state.redis.delete(`ap:inbound:seen:${id}`);
    state.redis.delete(`ap:inbound:handled:${id}`); // died between the send and the marker
    expect((await post(webhook(id))).result).toMatch(/^forwarded/);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.idempotencyKey).toBe(`inbound-forward:${id}`);
  });
});
