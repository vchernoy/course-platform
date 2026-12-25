import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KitClient, kitApiKey, kitKeyEnvName, kitSubscribe, kitTags } from "../lib/kit";
import { subscribeReturnPath, validSubscriberEmail } from "../lib/subscribe";

type Call = { method: string; url: string; body?: unknown; key?: string };

function fakeKit(opts: { tags?: { id: number; name: string }[]; state?: string | null; firstName?: string | null; failOn?: string } = {}) {
  const calls: Call[] = [];
  const tags = [...(opts.tags ?? [])];
  const f: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, key: (init?.headers as Record<string, string>)["X-Kit-Api-Key"] });
    if (opts.failOn && url.includes(opts.failOn)) return new Response("no", { status: 500 });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && url.includes("/subscribers?")) return json({ subscribers: opts.state ? [{ state: opts.state, first_name: opts.firstName ?? null }] : [] });
    if (method === "GET" && url.includes("/tags?")) return json({ tags, pagination: { has_next_page: false } });
    if (method === "POST" && url.endsWith("/tags")) {
      const t = { id: 100 + tags.length, name: (body as { name: string }).name };
      tags.push(t);
      return json({ tag: t }, 201);
    }
    return json({ subscriber: { id: 1 } }, 201);
  };
  return { calls, fetch: f };
}

describe("Kit client", () => {
  it("checks the state, upserts an active subscriber, creates tags (idempotent), tags by email, with the V4 key", async () => {
    const k = fakeKit();
    const kit = new KitClient("key-1", k.fetch);
    assert.equal(await kit.subscribe("a@x.com", ["interested: all", "student: c"], { firstName: "Ann" }), "ok");
    const sig = k.calls.map((c) => `${c.method} ${c.url.replace("https://api.kit.com/v4", "")}`);
    assert.deepEqual(sig, [
      "GET /subscribers?email_address=a%40x.com&status=all",
      "POST /subscribers",
      "POST /tags",
      "POST /tags/100/subscribers",
      "POST /tags",
      "POST /tags/101/subscribers",
    ]);
    assert.deepEqual(k.calls[1]!.body, { email_address: "a@x.com", first_name: "Ann", state: "active" });
    assert.deepEqual(k.calls[3]!.body, { email_address: "a@x.com" });
    assert.ok(k.calls.every((c) => c.key === "key-1"));
    // Tag ids are cached per client.
    await kit.subscribe("b@x.com", ["interested: all"]);
    assert.equal(k.calls.filter((c) => c.method === "POST" && c.url.endsWith("/tags")).length, 2);
  });

  it("a typed first name is only for an address Kit doesn't have; a checkout one always goes", async () => {
    const name = async (state: string | null, firstName?: string, newFirstName?: string) => {
      const k = fakeKit({ state });
      await new KitClient("k", k.fetch).subscribe("a@x.com", [], { firstName, newFirstName });
      return (k.calls.find((c) => c.method === "POST")!.body as { first_name?: string }).first_name;
    };
    assert.equal(await name(null, undefined, "Typed"), "Typed");
    assert.equal(await name("active", undefined, "Typed"), undefined);
    assert.equal(await name("active", "Ann"), "Ann");
    assert.equal(await name(null, "Ann", "Typed"), "Ann");
  });

  it("an account's first name fills an empty one in Kit and never replaces it, without more calls", async () => {
    const sent = async (state: string | null, inKit: string | null) => {
      const k = fakeKit({ state, firstName: inKit });
      await kitSubscribe("acme", "a@x.com", [], { firstNameIfNone: "Annie", env: { KIT_API_KEY_ACME: "k" }, fetch: k.fetch });
      assert.deepEqual(k.calls.map((c) => c.method), ["GET", "POST"]);
      return k.calls[1]!.body;
    };
    const plain = { email_address: "a@x.com", state: "active" };
    assert.deepEqual(await sent("active", "Anna"), plain);
    assert.deepEqual(await sent("active", null), { ...plain, first_name: "Annie" });
    assert.deepEqual(await sent("active", " "), { ...plain, first_name: "Annie" });
    assert.deepEqual(await sent(null, null), { ...plain, first_name: "Annie" });
  });

  it("leaves anyone not active in Kit alone (Kit can't reactivate), and says so", async () => {
    for (const state of ["cancelled", "bounced", "complained", "inactive"]) {
      const k = fakeKit({ state });
      assert.equal(await new KitClient("k", k.fetch).subscribe("a@x.com", ["student: c"]), "not-active", state);
      assert.ok(!k.calls.some((c) => c.method === "POST"), state);
    }
    const active = fakeKit({ state: "active" });
    assert.equal(await new KitClient("k", active.fetch).subscribe("a@x.com", []), "ok");
  });

  it("errors name the path and status, never the email", async () => {
    const k = fakeKit({ failOn: "/subscribers" });
    await assert.rejects(new KitClient("k", k.fetch).subscribe("secret@x.com", []), (e: Error) => /HTTP 500/.test(e.message) && !e.message.includes("secret"));
  });

  it("keys are per customer; without one nothing is called", async () => {
    assert.equal(kitKeyEnvName("vchernoy"), "KIT_API_KEY_VCHERNOY");
    assert.equal(kitKeyEnvName("claude-demo"), "KIT_API_KEY_CLAUDE_DEMO");
    assert.equal(kitApiKey("vchernoy", { KIT_API_KEY_VCHERNOY: " k " }), "k");
    const k = fakeKit();
    assert.equal(await kitSubscribe("vchernoy", "a@x.com", ["t"], { env: {}, fetch: k.fetch }), "disabled");
    assert.equal(k.calls.length, 0);
    assert.equal(kitTags.student("c"), "student: c");
  });
});

describe("subscribe form helpers", () => {
  it("validates emails and keeps return paths on this site", () => {
    assert.equal(validSubscriberEmail(" a.b+c@ex.co "), "a.b+c@ex.co");
    for (const bad of ["", "nope", "a@b", "a b@c.com", "<a@b.com>", 7, "x".repeat(250) + "@b.com"]) assert.equal(validSubscriberEmail(bad), null, String(bad));
    assert.equal(subscribeReturnPath("/p/c?code=X#notify", "ok"), "/p/c?code=X&subscribed=ok#notify");
    assert.equal(subscribeReturnPath("/s/site/page?subscribed=error", "ok"), "/s/site/page?subscribed=ok");
    for (const bad of ["https://evil.com", "//evil.com", "/\\evil", "/a/..//evil.com", "/a/../\\evil.com", "/x/..//evil.com?q=1#h", undefined]) {
      assert.equal(subscribeReturnPath(bad, "invalid"), "/?subscribed=invalid", String(bad));
    }
  });
});
