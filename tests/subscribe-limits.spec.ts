import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SUBSCRIBE_ACCOUNT_DAILY_LIMIT, SUBSCRIBE_EMAIL_DAILY_LIMIT, SUBSCRIBE_IP_DAILY_LIMIT } from "@/lib/subscribe-throttle";

const env = vi.hoisted(() => ({
  email: undefined as string | undefined,
  /** Redis: a counting fake, null for "not configured", "down" for configured but failing. */
  redis: "up" as "up" | "down" | null,
  inactive: new Set<string>(),
  counts: new Map<string, number>(),
}));

vi.mock("@/lib/authz", () => ({ getCurrentPerson: async () => ({ email: env.email, emails: env.email ? [env.email] : [] }) }));
vi.mock("@/lib/content-roots", async (orig) => ({
  ...(await orig<typeof import("@/lib/content-roots")>()),
  customerOfOffering: (s: string) => (s === "course" || s === "other-course" ? "acme" : s === "foreign" ? "elsewhere" : null),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
}));
vi.mock("@/lib/redis-env", () => ({
  redisFromEnv: () => {
    if (env.redis === null) return null;
    const down = env.redis === "down";
    const fail = () => {
      if (down) throw new Error("redis down");
    };
    return {
      incr: async (k: string) => (fail(), env.counts.set(k, (env.counts.get(k) ?? 0) + 1).get(k)!),
      decr: async (k: string) => (fail(), env.counts.set(k, (env.counts.get(k) ?? 0) - 1).get(k)!),
      expire: async () => (fail(), 1),
    };
  },
}));

import { POST } from "@/app/api/subscribe/route";

const kit = { calls: [] as string[], tags: new Set<string>() };

beforeEach(() => {
  Object.assign(env, { email: undefined, redis: "up" });
  env.inactive.clear();
  env.counts.clear();
  kit.calls = [];
  kit.tags.clear();
  vi.stubEnv("REFERRAL_SECRET", "test-secret");
  vi.stubEnv("KIT_API_KEY_ACME", "test-key");
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const p = String(url).replace("https://api.kit.com/v4", "");
    const method = init?.method ?? "GET";
    kit.calls.push(`${method} ${p.replace(/\?.*$/, "")}`);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, string>) : {};
    if (method === "GET") {
      const address = new URL(`https://x${p}`).searchParams.get("email_address") ?? "";
      return Response.json({ subscribers: env.inactive.has(address) ? [{ state: "cancelled" }] : [] });
    }
    if (p === "/tags") {
      kit.tags.add(body.name!);
      return Response.json({ tag: { id: kit.tags.size } });
    }
    return Response.json({});
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const post = async (fields: Record<string, string>, ip: string | Record<string, string> = "203.0.113.7") => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  const r = await POST(new NextRequest("https://site.test/api/subscribe", { method: "POST", body, headers: typeof ip === "string" ? { "x-forwarded-for": ip } : ip }));
  return r.headers.get("location")?.replace("https://site.test", "");
};
const OK = "/p/course?subscribed=ok";
const ERROR = "/p/course?subscribed=error";
const form = (email: string, extra: Record<string, string> = {}) => ({ email, offering: "course", return: "/p/course", ...extra });

describe("POST /api/subscribe limits", () => {
  it("refuses an address after its daily limit, without calling Kit again", async () => {
    for (let i = 0; i < SUBSCRIBE_EMAIL_DAILY_LIMIT; i++) expect(await post(form("a@x.com"), `198.51.100.${i}`)).toBe(OK);
    const before = kit.calls.length;
    expect(await post(form("A@x.com"), "198.51.100.99")).toBe(ERROR);
    expect(kit.calls).toHaveLength(before);
    // Another address from another IP is not affected.
    expect(await post(form("b@x.com"), "198.51.100.98")).toBe(OK);
  });

  it("refuses an IP address after its daily limit, whatever the addresses", async () => {
    for (let i = 0; i < SUBSCRIBE_IP_DAILY_LIMIT; i++) expect(await post(form(`p${i}@x.com`))).toBe(OK);
    const before = kit.calls.length;
    expect(await post(form("fresh@x.com"))).toBe(ERROR);
    expect(kit.calls).toHaveLength(before);
    expect(await post(form("fresh@x.com"), "203.0.113.8")).toBe(OK);
  });

  it("takes the visitor's address from the first forwarded one, else from x-real-ip", async () => {
    const same: Record<string, string>[] = [{ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "10.0.0.2" }, { "x-real-ip": "203.0.113.7" }];
    for (let i = 0; i < SUBSCRIBE_IP_DAILY_LIMIT; i++) expect(await post(form(`p${i}@x.com`), same[i % 2])).toBe(OK);
    expect(await post(form("fresh@x.com"))).toBe(ERROR);
    expect(await post(form("fresh@x.com"), { "x-forwarded-for": "10.0.0.1, 203.0.113.7" })).toBe(OK);
  });

  it("limits a signed-in account apart from anonymous traffic, and refused tries cost nothing", async () => {
    for (let i = 0; i < SUBSCRIBE_IP_DAILY_LIMIT; i++) await post(form(`p${i}@x.com`));
    expect(await post(form("fresh@x.com"))).toBe(ERROR);
    env.email = "me@verified.com";
    for (let i = 0; i < SUBSCRIBE_ACCOUNT_DAILY_LIMIT; i++) expect(await post({ offering: "course", return: "/p/course" })).toBe(OK);
    const before = kit.calls.length;
    expect(await post({ offering: "course", return: "/p/course" })).toBe(ERROR);
    expect(kit.calls).toHaveLength(before);
  });

  it("answers a refused try like any other failure, whichever limit it hit", async () => {
    for (let i = 0; i < SUBSCRIBE_EMAIL_DAILY_LIMIT; i++) await post(form("a@x.com"), `198.51.100.${i}`);
    const byEmail = await post(form("a@x.com"), "198.51.100.50");
    for (let i = 0; i < SUBSCRIBE_IP_DAILY_LIMIT; i++) await post(form(`p${i}@x.com`));
    const byIp = await post(form("fresh@x.com"));
    expect(byEmail).toBe(ERROR);
    expect(byIp).toBe(byEmail);
  });

  it("fails closed when the store is configured but failing, for everyone", async () => {
    env.redis = "down";
    expect(await post(form("a@x.com"))).toBe(ERROR);
    env.email = "me@verified.com";
    expect(await post({ offering: "course", return: "/p/course" })).toBe(ERROR);
    expect(kit.calls).toHaveLength(0);
  });

  it("without a store only signed-in visitors can subscribe", async () => {
    env.redis = null;
    expect(await post(form("a@x.com"))).toBe(ERROR);
    expect(kit.calls).toHaveLength(0);
    env.email = "me@verified.com";
    expect(await post({ offering: "course", return: "/p/course" })).toBe(OK);
  });
});

describe("POST /api/subscribe topics", () => {
  it("creates no tag for a topic that is not 'all' or an offering of the customer", async () => {
    for (const topic of ["made-up-topic", "foreign", "x".repeat(40)]) await post(form(`t${topic.length}@x.com`, { topic }), `198.51.100.${topic.length}`);
    expect([...kit.tags]).toEqual(["interested: all"]);
  });

  it("keeps 'all' and the customer's own offerings", async () => {
    await post(form("a@x.com", { topic: "other-course" }));
    await post(form("b@x.com", { topic: "all" }));
    await post(form("c@x.com")); // no topic: the offering itself
    expect([...kit.tags].sort()).toEqual(["interested: all", "interested: course", "interested: other-course"]);
  });
});

describe("POST /api/subscribe inactive addresses", () => {
  it("gives an anonymous caller the same answer for an inactive address as for an unknown one", async () => {
    env.inactive.add("gone@x.com");
    const a = await post(form("gone@x.com"));
    const b = await post(form("never-seen@x.com"));
    expect(a).toBe(OK);
    expect(b).toBe(a);
  });

  it("tells the signed-in owner of the address", async () => {
    env.inactive.add("me@verified.com");
    env.email = "me@verified.com";
    expect(await post({ offering: "course", return: "/p/course" })).toBe("/p/course?subscribed=inactive");
  });
});

describe("POST /api/subscribe, signed-in copy in the users repository", () => {
  let project: string;
  let cwd: ReturnType<typeof vi.spyOn>;
  const stored = () => {
    const dir = path.join(project, "acme-users/config/subscribers");
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).flatMap((topic) => fs.readdirSync(path.join(dir, topic)).map((f) => `${topic}/${f}`));
  };

  beforeEach(() => {
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "subscribe-limits-")));
    fs.mkdirSync(path.join(project, "config"), { recursive: true });
    fs.mkdirSync(path.join(project, "acme-users"), { recursive: true });
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n        enrollments: true\n");
    cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    env.email = "me@verified.com";
  });
  afterEach(() => {
    cwd.mockRestore();
    fs.rmSync(project, { recursive: true, force: true });
  });

  it("writes one record per account and topic, and none for a made-up topic", async () => {
    for (let i = 0; i < 5; i++) expect(await post({ offering: "course", topic: "course", return: "/p/course" })).toBe(OK);
    for (let i = 0; i < 5; i++) await post({ offering: "course", topic: `made-up-${i}`, return: "/p/course" });
    const files = stored();
    expect(files.map((f) => f.split("/")[0]).sort()).toEqual(["all", "course"]);
    expect(files).toHaveLength(2);
  });
});
