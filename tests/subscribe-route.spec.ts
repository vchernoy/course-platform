import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ email: undefined as string | undefined, kit: "ok" as string, throws: false, calls: [] as unknown[], copies: [] as unknown[] }));

vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));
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
  Object.assign(state, { email: undefined, kit: "ok", throws: false, calls: [], copies: [] });
});

describe("POST /api/subscribe", () => {
  it("subscribes a visitor's email to the offering's customer, tagged, without a copy in the repo (#89)", async () => {
    const r = await POST(req({ email: "a@x.com", offering: "course", topic: "all", return: "/p/course" }));
    expect(r.status).toBe(303);
    expect(loc(r)).toBe("/p/course?subscribed=ok");
    expect(state.calls).toEqual([["acme", "a@x.com", ["interested: all"]]]);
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

  it("tells someone who unsubscribed earlier that they can't be re-added from here", async () => {
    state.kit = "not-active";
    expect(loc(await POST(req({ email: "a@x.com", offering: "course", return: "/p/course" })))).toBe("/p/course?subscribed=inactive");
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
