import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  name: undefined as string | undefined,
  /** Addresses with an account in Clerk; "down": Clerk fails; "hangs": it never answers. */
  accounts: [] as string[] | "down" | "hangs",
  /** What was looked up for a typed name, in order. */
  looked: [] as string[],
  manual: [] as { email: string }[],
  household: [] as { email: string }[],
  records: [] as { email: string; name?: string; paidAt: string }[],
  past: [] as { email: string; name?: string }[],
  email: undefined as string | undefined, kit: "ok" as string, throws: false, calls: [] as unknown[], copies: [] as unknown[],
}));
const redis = vi.hoisted(() => {
  const counts = new Map<string, number>();
  return {
    counts,
    store: {
      incr: async (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1).get(k)!,
      decr: async (k: string) => counts.set(k, (counts.get(k) ?? 0) - 1).get(k)!,
      expire: async () => 1,
    },
  };
});

// Limits are covered in subscribe-limits.spec.ts; here a counting store stands in for Redis.
vi.mock("@/lib/contact-throttle", async (orig) => ({
  ...(await orig<typeof import("@/lib/contact-throttle")>()),
  contactHashSecret: () => "test-secret",
  throttleStore: () => redis.store,
}));

vi.mock("@/lib/authz", () => ({ getCurrentPerson: async () => ({ email: state.email, emails: state.email ? [state.email] : [], name: state.name }) }));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    users: {
      getUserList: async ({ emailAddress }: { emailAddress: string[] }) => {
        state.looked.push("account");
        if (state.accounts === "hangs") return new Promise(() => {});
        if (state.accounts === "down") throw new Error("Clerk down");
        return { data: state.accounts.filter((a) => emailAddress.includes(a)).map((id) => ({ id })) };
      },
    },
  }),
}));
vi.mock("@/lib/enrollment-records", () => ({
  loadAllEnrollmentRecords: () => state.records,
  loadCreditEnrollments: () => [],
  loadCredits: () => [],
  loadAccessChanges: () => [],
  loadHouseholdEvents: () => state.household,
  loadAccountNames: () => [],
}));
vi.mock("@/lib/students", () => ({ normalizeEmail: (e: string) => e.trim().toLowerCase(), loadStudentFileRows: () => (state.looked.push("records"), state.manual) }));
vi.mock("@/lib/past-students", () => ({ loadPastStudents: () => state.past }));
vi.mock("@/lib/content-roots", () => ({
  customerOfOffering: (s: string) => (s === "course" ? "acme" : null),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
}));
vi.mock("@/lib/kit", async (orig) => ({
  ...(await orig<typeof import("@/lib/kit")>()),
  kitSubscribe: async (...args: unknown[]) => {
    state.calls.push(args);
    if (state.throws) throw new Error("Kit POST /subscribers failed (HTTP 500)");
    return state.kit;
  },
}));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => true,
  writeSubscriberRecord: async (...args: unknown[]) => {
    state.copies.push(args);
    return "created";
  },
}));

import { POST } from "@/app/api/subscribe/route";
import { NextRequest } from "next/server";

const req = (fields: Record<string, string>, origin = "https://site.test") => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new NextRequest("https://site.test/api/subscribe", { method: "POST", body, headers: origin ? { origin } : {} });
};
const loc = (r: Response) => r.headers.get("location")?.replace("https://site.test", "");

beforeEach(() => {
  Object.assign(state, { name: undefined, accounts: [], looked: [], manual: [], household: [], records: [], past: [], email: undefined, kit: "ok", throws: false, calls: [], copies: [] });
  redis.counts.clear();
});

describe("POST /api/subscribe", () => {
  it("subscribes a visitor's email to the offering's customer, tagged, without a copy in the repo (#89)", async () => {
    const r = await POST(req({ email: "a@x.com", offering: "course", topic: "all", return: "/p/course" }));
    expect(r.status).toBe(303);
    expect(loc(r)).toBe("/p/course?subscribed=ok");
    expect(state.calls).toEqual([["acme", "a@x.com", ["interested: all"], {}]]);
    expect(state.copies).toHaveLength(0);
  });

  it("does not write repo copies for a flood of anonymous submissions (#89)", async () => {
    for (let i = 0; i < 50; i++) await POST(req({ email: `bot${i}@x.com`, offering: "course", return: "/p/course" }, ""));
    expect(state.copies).toHaveLength(0);
  });

  it("uses the signed-in account email, not the form field, and keeps a copy", async () => {
    state.email = "me@verified.com";
    await POST(req({ email: "someone-else@x.com", site: "promo", return: "/s/promo" }));
    expect((state.calls[0] as unknown[])[1]).toBe("me@verified.com");
    expect(state.copies).toHaveLength(1);
    expect(((state.copies[0] as unknown[])[1] as { email: string }).email).toBe("me@verified.com");
  });

  it("drops bots (honeypot) silently, rejects bad emails, unknown offerings and other sites", async () => {
    expect(loc(await POST(req({ email: "a@x.com", offering: "course", website: "http://spam", return: "/p/course" })))).toBe("/p/course?subscribed=ok");
    expect(state.calls).toHaveLength(0);
    expect(loc(await POST(req({ email: "nope", offering: "course", return: "/p/course" })))).toBe("/p/course?subscribed=invalid");
    expect(loc(await POST(req({ email: "a@x.com", offering: "other", return: "/p/other" })))).toBe("/p/other?subscribed=error");
    expect((await POST(req({ email: "a@x.com", offering: "course" }, "https://evil.com"))).status).toBe(403);
    expect(state.calls).toHaveLength(0);
  });

  // Changed with the limits: an anonymous visitor gets "ok" for such an address too (see subscribe-limits.spec.ts).
  it("tells the signed-in owner of an address that unsubscribed earlier that it can't be re-added from here", async () => {
    state.kit = "not-active";
    state.email = "me@verified.com";
    expect(loc(await POST(req({ offering: "course", return: "/p/course" })))).toBe("/p/course?subscribed=inactive");
    expect(state.copies).toHaveLength(0);
  });

  it("never redirects off-site, even with a path that normalizes to //host", async () => {
    expect(loc(await POST(req({ website: "bot", return: "/a/..//evil.com" })))).toBe("/?subscribed=ok");
  });

  it("reports an error when Kit is not set up or fails, and writes no copy", async () => {
    state.kit = "disabled";
    expect(loc(await POST(req({ email: "a@x.com", offering: "course", return: "/p/course" })))).toBe("/p/course?subscribed=error");
    state.kit = "ok";
    state.throws = true;
    expect(loc(await POST(req({ email: "a@x.com", offering: "course", return: "/p/course" })))).toBe("/p/course?subscribed=error");
    expect(state.copies).toHaveLength(0);
  });
});

describe("names with a sign-up (#400)", () => {
  const visitor = (name: string, email = "a@x.com") => POST(req({ email, name, offering: "course", return: "/p/course" }));
  const opts = () => (state.calls.at(-1) as unknown[])[3];

  it("a name typed by someone signed out goes to Kit as a first name for a new address only, never into our records", async () => {
    expect(loc(await visitor("  Pat \n Lee "))).toBe("/p/course?subscribed=ok");
    expect(opts()).toEqual({ newFirstName: "Pat" });
    expect(opts()).not.toHaveProperty("firstName");
    expect(state.copies).toHaveLength(0);
  });

  it("no typed name for an address with an account or in the customer's records; the answer is the same", async () => {
    state.accounts = ["ann@x.com"];
    state.records = [{ email: "Bob@x.com", paidAt: "2027-01-01T00:00:00.000Z" }];
    state.past = [{ email: "kim@x.com" }];
    state.manual = [{ email: "Dan@x.com" }];
    state.household = [{ email: "eve@x.com" }];
    for (const email of ["Ann@X.com", "bob@x.com", "kim@x.com", "dan@x.com", "eve@x.com"]) {
      expect(loc(await visitor("Mallory", email)), email).toBe("/p/course?subscribed=ok");
      expect(opts(), email).toEqual({});
    }
  });

  it("Clerk doesn't answer: subscribed, without the name", async () => {
    state.accounts = "down";
    expect(loc(await visitor("Pat"))).toBe("/p/course?subscribed=ok");
    expect(opts()).toEqual({});
  });

  it("Clerk hangs: subscribed without the name after 2.5 seconds", async () => {
    state.accounts = "hangs";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let done: string | null | undefined;
      const answer = visitor("Pat").then((r) => (done = loc(r)));
      while (!state.looked.includes("account")) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(2_400);
      expect(done).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      await new Promise((r) => setImmediate(r));
      expect(done).toBe("/p/course?subscribed=ok");
      await answer;
      expect(opts()).toEqual({});
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks up both the account and the records for every address, so the time doesn't tell which one knows it", async () => {
    state.accounts = ["ann@x.com"];
    state.manual = [{ email: "dan@x.com" }];
    for (const email of ["ann@x.com", "dan@x.com", "new@x.com"]) {
      state.looked = [];
      await visitor("Pat", email);
      expect([...state.looked].sort(), email).toEqual(["account", "records"]);
    }
  });

  it("links, addresses and template tags typed as a name are dropped; a very long name doesn't stop the sign-up", async () => {
    for (const bad of ["https://evil.example", "evil.example", "a@evil.example", "{{x}}", "<b>Pat</b>", "\u0000\u202e", " "]) {
      expect(loc(await visitor(bad)), bad).toBe("/p/course?subscribed=ok");
      expect(opts(), bad).toEqual({});
      redis.counts.clear();
    }
    await visitor("x".repeat(5000));
    expect(opts()).toEqual({ newFirstName: "x".repeat(100) });
  });

  it("signed in: the account's name goes into our record and Kit, not the form's; a checkout name comes first, and either only fills an empty one in Kit", async () => {
    Object.assign(state, { email: "me@verified.com", name: "Ann Lee" });
    await visitor("Mallory");
    expect(opts()).toEqual({ firstNameIfNone: "Ann" });
    expect((state.copies[0] as unknown[])[1]).toMatchObject({ email: "me@verified.com", name: "Ann Lee" });
    state.records = [{ email: "me@verified.com", name: "Anna Lee", paidAt: "2027-01-01T00:00:00.000Z" }];
    await visitor("Mallory");
    expect(opts()).toEqual({ firstNameIfNone: "Anna" });
    Object.assign(state, { name: undefined, records: [] });
    await visitor("Mallory");
    expect(opts()).toEqual({});
    expect((state.copies.at(-1) as unknown[])[1]).not.toHaveProperty("name");
  });
});
