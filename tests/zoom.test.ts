import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { cancelRegistration, clearZoomCache, personalJoin, personalJoinUrl, ZoomClient, withPayment, zoomBlocked, zoomClosed, zoomCredentials, zoomPayments, ZOOM_CLOSE_GRACE_MS } from "../lib/zoom";
import { fakeZoom } from "./zoom-fake";

const pat = { email: "pat@mail.net", firstName: "Pat" };

describe("zoom registration (#68)", () => {
  beforeEach(() => clearZoomCache());

  it("credentials come from per-customer env, all three or none", () => {
    assert.equal(zoomCredentials("vchernoy", {}), null);
    assert.equal(zoomCredentials("vchernoy", { ZOOM_ACCOUNT_ID_VCHERNOY: "a", ZOOM_CLIENT_ID_VCHERNOY: "c" }), null);
    assert.deepEqual(zoomCredentials("my-co", { ZOOM_ACCOUNT_ID_MY_CO: "a", ZOOM_CLIENT_ID_MY_CO: "c", ZOOM_CLIENT_SECRET_MY_CO: "s" }), { accountId: "a", clientId: "c", clientSecret: "s" });
  });

  it("registers and approves a new student once, then serves the link from the cache", async () => {
    const z = fakeZoom();
    const url = await personalJoinUrl(z.api, "83212345678", pat, 0);
    assert.equal(url, "https://zoom.us/w/1?tk=1");
    assert.equal(z.regs[0]!.status, "approved");
    const before = z.calls.length;
    assert.equal(await personalJoinUrl(z.api, "83212345678", { ...pat, email: "PAT@mail.net" }, 1000), url);
    assert.equal(z.calls.length, before, "no Zoom call for a cached link");
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 2000), { url, approved: false });
    clearZoomCache();
    assert.deepEqual(await personalJoin(fakeZoom().api, "83212345678", pat, 0), { url, approved: true }, "a new approval is reported");
  });

  it("an already-approved student gets their link without a new registration", async () => {
    const z = fakeZoom([{ id: "r9", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=9", status: "approved" }]);
    assert.equal(await personalJoinUrl(z.api, "83212345678", pat), "https://zoom.us/w/1?tk=9");
    assert.ok(!z.calls.some((c) => c.startsWith("POST /v2")));
  });

  it("someone who registered themselves (pending) is approved, not registered twice", async () => {
    const z = fakeZoom([{ id: "r7", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=7", status: "pending" }], { duplicateIs400: true });
    assert.equal(await personalJoinUrl(z.api, "83212345678", pat), "https://zoom.us/w/1?tk=7");
    assert.equal(z.regs.length, 1);
    assert.equal(z.regs[0]!.status, "approved");
  });

  it("someone the host denied stays out, and gets in once the host approves them (#119)", async () => {
    const z = fakeZoom([{ id: "r7", email: "Pat@Mail.net", join_url: "https://zoom.us/w/1?tk=7", status: "denied" }]);
    const out = { url: null, approved: false, denied: true };
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 0), out);
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 1000), out);
    assert.ok(!z.calls.some((c) => /^(POST|PUT) \/v2/.test(c)), "neither registered nor approved");
    await assert.rejects(personalJoinUrl(z.api, "83212345678", pat, 1000), (e: Error) => /denied by the host/.test(e.message) && !e.message.includes("mail.net"));
    // The host approves them in Zoom: in at the next look, well within the cache time.
    z.regs[0]!.status = "approved";
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 2000), { url: "https://zoom.us/w/1?tk=7", approved: false });
  });

  it("a denial after a link was given counts once the cached link is up (10 minutes)", async () => {
    const z = fakeZoom();
    const url = await personalJoinUrl(z.api, "83212345678", pat, 0);
    z.regs[0]!.status = "denied";
    assert.equal(await personalJoinUrl(z.api, "83212345678", pat, 9 * 60_000), url);
    assert.equal((await personalJoin(z.api, "83212345678", pat, 10 * 60_000)).url, null);
    assert.equal(z.regs[0]!.status, "denied");
  });

  it("a registration the platform cancelled is approved again even when Zoom lists it as denied; one it didn't isn't", async () => {
    const reg = (id: string) => ({ id, email: "pat@mail.net", join_url: `https://zoom.us/w/1?tk=${id}`, status: "denied" as const });
    const z = fakeZoom([reg("r7")], { duplicateIs400: true });
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 0, { cancelledByUs: ["r7"] }), { url: "https://zoom.us/w/1?tk=r7", approved: true });
    const other = fakeZoom([reg("r7"), reg("r8")], { duplicateIs400: true, customer: "other" });
    assert.equal((await personalJoin(other.api, "83212345678", pat, 0, { cancelledByUs: ["r7"] })).url, null);
  });

  it("refused after a cancellation and in no list: only the newest registration the platform cancelled is approved", async () => {
    const reg = (id: string, status: "cancelled" | "denied" = "cancelled") => ({ id, email: "pat@mail.net", join_url: `https://zoom.us/w/1?tk=${id}`, status });
    const opts = { cancelledCantRegister: true };
    const z = fakeZoom([reg("r7"), reg("r8")], opts);
    assert.deepEqual(await personalJoin(z.api, "83212345678", pat, 0, { cancelledByUs: ["r7", "r8"] }), { url: "https://zoom.us/w/1?tk=r8", approved: true });
    assert.deepEqual(z.regs.map((r) => r.status), ["cancelled", "approved"]);
    // Nothing remembered: nobody is approved.
    const none = fakeZoom([reg("r7")], { ...opts, customer: "none" });
    await assert.rejects(personalJoin(none.api, "83212345678", pat, 0), /HTTP 400/);
    // Denied by the host as well: the denial stands.
    const denied = fakeZoom([reg("r7"), reg("r8", "denied")], { ...opts, customer: "denied" });
    assert.equal((await personalJoin(denied.api, "83212345678", pat, 0, { cancelledByUs: ["r7"] })).url, null);
    for (const w of [none, denied]) assert.ok(!w.calls.some((c) => c.startsWith("PUT")));
  });

  it("finds a denial on a later page of Zoom's list", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `x${i}`, email: `x${i}@mail.net`, join_url: "https://zoom.us/w/1?tk=x", status: "denied" as const }));
    const z = fakeZoom([...many, { id: "r7", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=7", status: "denied" }], { pageSize: 2 });
    assert.equal((await personalJoin(z.api, "83212345678", pat)).url, null);
    assert.equal(z.calls.filter((c) => c.endsWith("?denied")).length, 3);
  });

  it("nobody is registered or approved while the denied list can't be read to the end", async () => {
    for (const status of [429, 500]) {
      clearZoomCache();
      const z = fakeZoom([{ id: "r7", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=7", status: "pending" }], { fail: (c) => (c.endsWith("?denied") ? status : null) });
      await assert.rejects(personalJoin(z.api, "83212345678", pat), new RegExp(`HTTP ${status}`));
      assert.ok(!z.calls.some((c) => /^(POST|PUT) \/v2/.test(c)));
    }
    // An unreadable answer, and a list that never ends.
    for (const [body, error] of [["not json", /no list/], [JSON.stringify({ registrants: [], next_page_token: "again" }), /too many pages/]] as const) {
      const api = new ZoomClient("acme", { accountId: "a", clientId: "c", clientSecret: "s" }, (async (u: string | URL | Request) =>
        new Response(String(u).includes("oauth") ? JSON.stringify({ access_token: "t" }) : body)) as typeof fetch);
      await assert.rejects(api.registrants("83212345678", "denied"), error);
    }
  });

  it("a refund cancels the registration and drops the cached link", async () => {
    const z = fakeZoom();
    await personalJoinUrl(z.api, "83212345678", pat);
    assert.equal(await cancelRegistration(z.api, "83212345678", "Pat@mail.net"), true);
    assert.equal(z.regs[0]!.status, "cancelled");
    assert.equal(await cancelRegistration(z.api, "83212345678", "nobody@mail.net"), false);
    // The ids are handed over before Zoom is asked to cancel; a denied registration isn't one of them.
    const w = fakeZoom([
      { id: "r1", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=1", status: "approved" },
      { id: "r2", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=2", status: "denied" },
    ]);
    const seen: unknown[] = [];
    await cancelRegistration(w.api, "83212345678", "pat@mail.net", async (ids) => void seen.push(ids, w.regs[0]!.status));
    assert.deepEqual(seen, [["r1"], "approved"]);
    assert.equal(w.regs[1]!.status, "denied");
  });

  it("fresh: a link cancelled elsewhere (another server's refund) isn't served from the cache", async () => {
    const z = fakeZoom();
    const first = await personalJoinUrl(z.api, "83212345678", pat, 0);
    z.regs[0]!.status = "cancelled"; // cancelled by the refund webhook on another server
    assert.equal(await personalJoinUrl(z.api, "83212345678", pat, 1000), first, "the plain call trusts its cache");
    const again = await personalJoinUrl(z.api, "83212345678", pat, 2000, { fresh: true });
    assert.notEqual(again, first);
    assert.equal(z.regs.at(-1)!.status, "approved");
  });

  it("two customers with the same meeting id never share cached links", async () => {
    const a = fakeZoom([{ id: "a1", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=acme", status: "approved" }], { customer: "acme" });
    const b = fakeZoom([{ id: "b1", email: "pat@mail.net", join_url: "https://zoom.us/w/1?tk=other", status: "approved" }], { customer: "other" });
    assert.equal(await personalJoinUrl(a.api, "83212345678", pat, 0), "https://zoom.us/w/1?tk=acme");
    assert.equal(await personalJoinUrl(b.api, "83212345678", pat, 1000), "https://zoom.us/w/1?tk=other");
    // Cancelling at one customer leaves the other's cached link.
    await cancelRegistration(b.api, "83212345678", "pat@mail.net");
    const before = a.calls.length;
    assert.equal(await personalJoinUrl(a.api, "83212345678", pat, 2000), "https://zoom.us/w/1?tk=acme");
    assert.equal(a.calls.length, before, "still served from the cache");
  });

  it("errors name the status and path, never the email", async () => {
    const api = new ZoomClient("acme", { accountId: "a", clientId: "c", clientSecret: "s" }, (async (u: string | URL | Request) =>
      String(u).includes("oauth") ? new Response(JSON.stringify({ access_token: "t" })) : new Response("{}", { status: 500 })) as typeof fetch);
    await assert.rejects(personalJoinUrl(api, "83212345678", pat), (e: Error) => /HTTP 500/.test(e.message) && !e.message.includes("pat@"));
  });

  it("an owner's closure holds off a new registration until it deploys, or until they pay again", () => {
    const closedAt = "2027-01-01T00:00:00.000Z";
    const t = Date.parse(closedAt) + 3600_000;
    const closed = { ...zoomPayments({ zoomPayments: { spring: { paid: [], refunded: [], closedAt } } }, "spring") };
    assert.equal(closed.closedAt, closedAt);
    assert.equal(zoomPayments({ zoomPayments: { spring: { paid: [], refunded: [], closedAt: null } } }, "spring").closedAt, undefined);
    assert.equal(zoomClosed(closed, t), true);
    assert.equal(zoomClosed(closed, Date.parse(closedAt) + ZOOM_CLOSE_GRACE_MS + 1), false);
    assert.equal(zoomClosed({ paid: [], refunded: [] }, t), false);
    // Given back: the hold is gone, the history stays (a cached link may be a cancelled one).
    assert.deepEqual(zoomPayments({ zoomPayments: { spring: { paid: [], refunded: [], closedAt: null, wasClosed: true } } }, "spring"), { paid: [], refunded: [], wasClosed: true });
    // A payment kept from before the closure doesn't lift it; one after it does.
    const before = withPayment(closed, { kind: "paid", session: "cs_1", at: "2026-12-01T00:00:00.000Z" });
    assert.equal(before.closedAt, closedAt, "payments keep the mark");
    assert.equal(zoomClosed(before, t), true);
    assert.equal(zoomClosed(withPayment(before, { kind: "paid", session: "cs_2", at: "2027-01-01T00:30:00.000Z" }), t), false);
  });

  it("a refund blocks new registrations until access is restored", () => {
    const at = "2027-01-01T00:00:00Z";
    const t = Date.parse("2027-01-01T00:30:00Z");
    const later = Date.parse("2027-01-02T00:00:00Z");
    const none = { paid: [], refunded: [] };
    const ref1 = withPayment(withPayment(none, { kind: "paid", session: "cs_1", at }), { kind: "refunded", session: "cs_1", at });
    assert.deepEqual({ ...zoomPayments({ zoomPayments: { spring: ref1 } }, "spring") }, { paid: ["cs_1"], refunded: ["cs_1"], refundedAt: at, paidAt: ref1.paidAt });
    assert.equal(zoomPayments({ zoomPayments: { spring: ref1 } }, "spring").paidAt?.cs_1, at);
    assert.deepEqual(zoomPayments({ zoomPayments: {} }, "constructor"), none);
    assert.equal(withPayment(ref1, { kind: "refunded", session: "cs_1", at: "2027-02-01T00:00:00Z" }), ref1, "a retry changes nothing");
    assert.equal(zoomBlocked(none, [{ stripeSession: "cs_1" }], false, t), false);
    // Deploy lag: the refunded record still shows as paid; the live state wins.
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1" }], false, t), true);
    assert.equal(zoomBlocked(none, [{ stripeSession: "cs_1", refund: {} }], false, later), true);
    // Two purchases, both refunded before the deploy: neither stands.
    const ref2 = withPayment(withPayment(ref1, { kind: "paid", session: "cs_2", at }), { kind: "refunded", session: "cs_2", at });
    assert.equal(zoomBlocked(ref2, [{ stripeSession: "cs_1" }, { stripeSession: "cs_2" }], false, t), true);
    // Bought again: the new purchase stands before its record is deployed.
    const again = withPayment(ref1, { kind: "paid", session: "cs_3", at });
    assert.equal(zoomBlocked(again, [{ stripeSession: "cs_1", refund: {} }], false, t), false);
    // ... but not once the deploy grace is over: a record still missing then was deleted.
    assert.equal(zoomBlocked(again, [{ stripeSession: "cs_1", refund: {} }], false, later), true);
    // Re-enrolled with a credit (its id stands in for a checkout id), before the credit file deploys.
    const credit = withPayment(ref1, { kind: "paid", session: "credit-abcdefghijkl", at });
    assert.equal(zoomBlocked(credit, [{ stripeSession: "cs_1", refund: {} }], false, t), false);
    // Once deployed, the credit enrollment counts as a manual grant.
    assert.equal(zoomBlocked(credit, [{ stripeSession: "cs_1", refund: {} }], true, later), false);
    // An undeployed purchase with no time (older state) doesn't stand.
    assert.equal(zoomBlocked({ ...again, paidAt: undefined }, [{ stripeSession: "cs_1", refund: {} }], false, t), true);
    assert.equal(withPayment(again, { kind: "paid", session: "cs_3", at: "2027-03-01T00:00:00Z" }), again, "a paid retry keeps the first time");
    // Restored: refund file deleted (after the lag), a manual row, or another purchase.
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1" }], false, later), false);
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1", refund: {} }], true, later), false);
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1", refund: {} }, { stripeSession: "cs_9" }], false, later), false);
    // An expired grant restores nothing.
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1", refund: {} }, { stripeSession: "cs_9", until: "2026-12-31" }], false, later), true);
    assert.equal(zoomBlocked(ref1, [{ stripeSession: "cs_1", until: "2026-12-31" }], false, later), true);
  });
});
