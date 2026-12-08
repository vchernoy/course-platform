import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminsConfig } from "@/lib/admins";
import { EMAIL_DAILY_LIMIT, IP_DAILY_LIMIT, SITE_DAILY_LIMIT } from "@/lib/contact";
import type { ThrottleStore } from "@/lib/contact-throttle";
import { validateSiteContent } from "@/lib/sites";

/**
 * POST /api/contact (`<ContactForm />` on site pages): who may post, the limits, and that the email
 * goes to the course team only (reply-to the visitor), never to the address a visitor typed.
 */
const state = vi.hoisted(() => ({
  viewer: { isTeam: false } as { email?: string; isTeam: boolean },
  store: null as unknown,
  writable: true,
  writeThrows: false,
  writes: [] as Record<string, unknown>[],
  mails: [] as { to: readonly string[]; replyTo: string; subject: string; text: string }[],
  alerts: [] as unknown[],
  sendResult: "sent" as "sent" | "failed" | "disabled",
  sources: {} as Record<string, string>,
  noAdmins: false,
}));

const SITE = validateSiteContent({
  title: "Promo",
  visibility: "public",
  navigation: [{ title: "Home", page: "index" }],
  pages: {
    soon: { draft: true },
    secret: { visibility: "private", sharedWith: ["friend@example.com"] },
    members: { access: "members" },
  },
});

vi.mock("@/lib/site-viewer", () => ({ currentSiteViewer: async () => state.viewer }));
vi.mock("@/lib/content-roots", async (orig) => ({
  ...(await orig<typeof import("@/lib/content-roots")>()),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
  customerOfOffering: (s: string) => (s === "course" ? "acme" : s === "theirs" ? "other" : null),
}));
vi.mock("@/lib/sites", async (orig) => ({
  ...(await orig<typeof import("@/lib/sites")>()),
  loadSite: (s: string) => {
    if (s !== "promo") throw new Error("no site");
    return SITE;
  },
  loadSitePageSource: (_s: string, page: string) => {
    if (!(page in state.sources)) throw new Error("no page");
    return state.sources[page];
  },
}));
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadOffering: (s: string) => ({ slug: s, title: "Investing Basics", help: { other: ["owner", "editors"] } }),
}));
vi.mock("@/lib/admins", async (orig) => ({
  ...(await orig<typeof import("@/lib/admins")>()),
  loadAdminsForCustomer: (): AdminsConfig => ({
    admins: state.noAdmins ? [] : [
      { email: "course-owner@example.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course" } }] },
      { email: "course-editor@example.com", assignments: [{ role: "editor", scope: { type: "offering", slug: "course" } }] },
      { email: "site-owner@example.com", assignments: [{ role: "owner", scope: { type: "site", slug: "promo" } }] },
      { email: "site-editor@example.com", assignments: [{ role: "editor", scope: { type: "site", slug: "promo" } }] },
    ],
  }),
}));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => state.writable,
  writeContactMessage: async (_customer: string, m: Record<string, unknown>) => {
    if (state.writeThrows) throw new Error("GitHub PUT failed (HTTP 500)");
    state.writes.push(m);
    return { result: "created", message: { ...m, id: `20271201-0123456789ab-${state.writes.length}` } };
  },
}));
vi.mock("@/lib/question-email", () => ({
  sendQuestionEmail: async (_customer: string, mail: (typeof state.mails)[number]) => {
    state.mails.push(mail);
    return state.sendResult;
  },
  fallbackRecipient: () => "support@example.com",
}));
vi.mock("@/lib/alerts", () => ({ sendAlert: async (a: unknown) => void state.alerts.push(a) }));
vi.mock("@/lib/contact-throttle", async (orig) => ({
  ...(await orig<typeof import("@/lib/contact-throttle")>()),
  throttleStore: () => state.store,
}));

import { POST } from "@/app/api/contact/route";
import { NextRequest } from "next/server";

function fakeRedis(opts: { fail?: boolean } = {}) {
  const counts = new Map<string, number>();
  const store = {
    incr: async (k: string) => {
      if (opts.fail) throw new Error("redis down");
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k)!;
    },
    decr: async (k: string) => {
      counts.set(k, (counts.get(k) ?? 0) - 1);
      return counts.get(k)!;
    },
    expire: async () => 1,
  } as unknown as ThrottleStore;
  return { store, counts };
}

const FIELDS = { site: "promo", page: "index", email: "visitor@example.com", name: "Pat", message: "When does the next class start?" };
const req = (fields: Record<string, string>, opts: { origin?: string; ip?: string; json?: boolean } = {}) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? "203.0.113.7" };
  if (opts.origin !== "") headers.origin = opts.origin ?? "https://site.test";
  if (opts.json !== false) headers.accept = "application/json";
  return new NextRequest("https://site.test/api/contact", { method: "POST", body, headers });
};
const post = async (fields: Record<string, string>, opts?: Parameters<typeof req>[1]) => {
  const r = await POST(req(fields, opts));
  return ((await r.json()) as { state: string }).state;
};

beforeEach(() => {
  Object.assign(state, {
    viewer: { isTeam: false },
    store: fakeRedis().store,
    writable: true,
    writeThrows: false,
    writes: [],
    mails: [],
    alerts: [],
    sendResult: "sent",
    noAdmins: false,
    sources: {
      index: "# Promo\n\nОстались вопросы? [Напишите нам](#contact)\n\n<ContactForm />\n",
      course: '# Course\n\n<ContactForm offering="course" />\n',
      soon: "<ContactForm />",
      secret: "<ContactForm />",
      members: "<ContactForm />",
      plain: "# No form here\n",
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/contact", () => {
  it("records the message and emails the site's owners, reply-to the visitor", async () => {
    expect(await post(FIELDS)).toBe("ok");
    expect(state.writes).toEqual([
      expect.objectContaining({ site: "promo", page: "index", name: "Pat", email: "visitor@example.com", verified: false, message: "When does the next class start?" }),
    ]);
    expect(state.writes[0]).not.toHaveProperty("offering");
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0]!.to).toEqual(["site-owner@example.com"]);
    expect(state.mails[0]!.replyTo).toBe("visitor@example.com");
    expect(state.mails[0]!.text).toContain("typed by the visitor, not verified");
  });

  it("sends a course's form to that course's Help team, never to the typed address", async () => {
    expect(await post({ ...FIELDS, page: "course", offering: "course", email: "victim@example.com" })).toBe("ok");
    expect(state.writes[0]).toMatchObject({ offering: "course", page: "course" });
    const mail = state.mails[0]!;
    expect(mail.to).toEqual(["course-editor@example.com", "course-owner@example.com"]);
    expect(mail.to).not.toContain("victim@example.com");
    expect(mail.subject).toMatch(/^\[Investing Basics\] Contact form: /);
    // Only one email per message: none goes anywhere else.
    expect(state.mails).toHaveLength(1);
  });

  it("falls back to the customer's support address when admins.yaml names nobody", async () => {
    state.noAdmins = true;
    expect(await post(FIELDS)).toBe("ok");
    expect(state.mails[0]!.to).toEqual(["support@example.com"]);
    expect(state.mails[0]!.replyTo).toBe("visitor@example.com");
  });

  it("accepts only a form the page really has: no picking another course or posting for a page without a form", async () => {
    expect(await post({ ...FIELDS, offering: "course" })).toBe("unavailable"); // index's form names no course
    expect(await post({ ...FIELDS, page: "course" })).toBe("unavailable"); // course's form names one
    expect(await post({ ...FIELDS, page: "plain" })).toBe("unavailable");
    state.sources.index = '<ContactForm offering="theirs" />';
    expect(await post({ ...FIELDS, offering: "theirs" })).toBe("unavailable"); // another customer's course
    expect(state.writes).toHaveLength(0);
    expect(state.mails).toHaveLength(0);
  });

  it("drops bots (honeypot) silently: nothing recorded or sent", async () => {
    expect(await post({ ...FIELDS, website: "http://spam.example.com" })).toBe("ok");
    expect(state.writes).toHaveLength(0);
    expect(state.mails).toHaveLength(0);
  });

  it("rejects bad input: email, empty, too long, links", async () => {
    expect(await post({ ...FIELDS, email: "not-an-email" })).toBe("invalid");
    expect(await post({ ...FIELDS, email: `${"a".repeat(250)}@example.com` })).toBe("invalid");
    expect(await post({ ...FIELDS, message: "   " })).toBe("empty");
    expect(await post({ ...FIELDS, message: "x".repeat(4001) })).toBe("long");
    expect(await post({ ...FIELDS, name: "n".repeat(101) })).toBe("long");
    expect(await post({ ...FIELDS, message: "see https://spam.example.com" })).toBe("links");
    expect(state.writes).toHaveLength(0);
  });

  it("refuses another origin (403)", async () => {
    expect((await POST(req(FIELDS, { origin: "https://evil.example.com" }))).status).toBe(403);
    expect(state.writes).toHaveLength(0);
  });

  it("refuses pages the visitor can't read: drafts (even for the team), private, locked, unknown", async () => {
    expect(await post({ ...FIELDS, page: "soon" })).toBe("unavailable");
    state.viewer = { email: "owner@example.com", isTeam: true };
    expect(await post({ ...FIELDS, page: "soon" })).toBe("unavailable");
    state.viewer = { isTeam: false };
    expect(await post({ ...FIELDS, page: "secret" })).toBe("unavailable");
    state.viewer = { email: "stranger@example.com", isTeam: false };
    expect(await post({ ...FIELDS, page: "secret" })).toBe("unavailable");
    state.viewer = { isTeam: false };
    expect(await post({ ...FIELDS, page: "members" })).toBe("unavailable");
    expect(await post({ ...FIELDS, site: "nope" })).toBe("unavailable");
    expect(await post({ ...FIELDS, page: "../x" })).toBe("unavailable");
    expect(state.writes).toHaveLength(0);
    // The person a private page is shared with can read it, so may write.
    state.viewer = { email: "friend@example.com", isTeam: false };
    expect(await post({ ...FIELDS, page: "secret" })).toBe("ok");
  });

  it("is unavailable when the customer's users source can't record messages", async () => {
    state.writable = false;
    expect(await post(FIELDS)).toBe("unavailable");
  });

  it("without Redis: anonymous visitors are asked to sign in, signed-in ones may write", async () => {
    state.store = null;
    expect(await post(FIELDS)).toBe("signin");
    expect(state.writes).toHaveLength(0);
    state.viewer = { email: "student@example.com", isTeam: false };
    expect(await post({ ...FIELDS, email: "someone-else@example.com" })).toBe("ok");
    // The verified account email, not the field.
    expect(state.writes[0]).toMatchObject({ email: "student@example.com", verified: true });
    expect(state.mails[0]!.replyTo).toBe("student@example.com");
  });

  it("a Redis error refuses anonymous visitors but lets signed-in ones through", async () => {
    state.store = fakeRedis({ fail: true }).store;
    expect(await post(FIELDS)).toBe("error");
    state.viewer = { email: "student@example.com", isTeam: false };
    expect(await post(FIELDS)).toBe("ok");
  });

  it("limits per email and per IP address a day", async () => {
    for (let i = 0; i < EMAIL_DAILY_LIMIT; i++) expect(await post(FIELDS, { ip: `198.51.100.${i}` })).toBe("ok");
    expect(await post({ ...FIELDS, email: "Visitor@Example.com" }, { ip: "198.51.100.99" })).toBe("limit");
    for (let i = 0; i < IP_DAILY_LIMIT; i++) expect(await post({ ...FIELDS, email: `v${i}@example.com` }, { ip: "192.0.2.1" })).toBe("ok");
    expect(await post({ ...FIELDS, email: "fresh@example.com" }, { ip: "192.0.2.1" })).toBe("limit");
    expect(state.writes).toHaveLength(EMAIL_DAILY_LIMIT + IP_DAILY_LIMIT);
  });

  it("caps a site's messages a day, from everyone together", async () => {
    for (let i = 0; i < SITE_DAILY_LIMIT; i++) expect(await post({ ...FIELDS, email: `p${i}@example.com` }, { ip: `10.0.${i}.1` })).toBe("ok");
    expect(await post({ ...FIELDS, email: "late@example.com" }, { ip: "10.9.9.9" })).toBe("limit");
  });

  it("a failed record is an error and gives the day's tries back", async () => {
    const r = fakeRedis();
    state.store = r.store;
    state.writeThrows = true;
    expect(await post(FIELDS)).toBe("error");
    expect([...r.counts.values()].every((n) => n === 0)).toBe(true);
    expect(state.mails).toHaveLength(0);
  });

  it("a failed email still counts as sent (the inbox has it) and alerts the operator, without addresses", async () => {
    state.sendResult = "failed";
    expect(await post(FIELDS)).toBe("ok");
    expect(state.alerts).toHaveLength(1);
    expect(JSON.stringify(state.alerts)).not.toContain("visitor@example.com");
  });

  it("logs no email, name or message", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.writeThrows = true;
    await post(FIELDS);
    state.writeThrows = false;
    state.store = fakeRedis({ fail: true }).store;
    await post(FIELDS);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).not.toMatch(/visitor@example\.com|Pat|next class|203\.0\.113\.7/);
  });

  it("without JavaScript: redirects back to the page with the state, never off-site", async () => {
    const r = await POST(req(FIELDS, { json: false }));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://site.test/s/promo?contact=ok#contact");
    const r2 = await POST(req({ ...FIELDS, page: "course", offering: "course" }, { json: false }));
    expect(r2.headers.get("location")).toBe("https://site.test/s/promo/course?contact=ok#contact");
    const r3 = await POST(req({ ...FIELDS, site: "//evil.example.com" }, { json: false }));
    expect(r3.headers.get("location")).toBe("https://site.test/?contact=unavailable#contact");
  });
});
