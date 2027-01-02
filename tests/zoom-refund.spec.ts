/**
 * What a full refund cancels in Zoom (lib/zoom-join.ts zoomAfterRefund): the registrations of every
 * verified address of the buyer's account, and of the household members who lose access with the
 * payment. Whoever still has another way in stays, and whoever comes back later gets in without the
 * host. On real record files, with a fake Zoom and fake accounts, with and without Redis.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeZoom, type Reg } from "./zoom-fake";

type User = { id: string; firstName: string; lastName: null; privateMetadata: Record<string, unknown>; primaryEmailAddress: unknown; emailAddresses: { emailAddress: string; verification: { status: string } }[] };

const state = vi.hoisted(() => ({
  users: [] as unknown[],
  me: "",
  accountDown: false,
  zoom: null as unknown as { fetch: typeof fetch },
  session: null as null | { id: string; metadata: Record<string, string> },
  alerts: [] as unknown[],
}));

vi.mock("@clerk/nextjs/server", () => {
  const all = () => state.users as User[];
  return {
    currentUser: async () => all().find((u) => u.id === state.me) ?? null,
    clerkClient: async () => ({
      users: {
        getUser: async (id: string) => {
          if (state.accountDown) throw new Error("account service down");
          return all().find((u) => u.id === id)!;
        },
        getUserList: async (q: { emailAddress: string[] }) => ({ data: all().filter((u) => u.emailAddresses.some((a) => q.emailAddress.includes(a.emailAddress))) }),
        updateUserMetadata: async (id: string, patch: { privateMetadata: unknown }) => {
          const { mergePatch } = await import("@/lib/user-state");
          const u = all().find((x) => x.id === id)!;
          u.privateMetadata = mergePatch(u.privateMetadata, patch.privateMetadata) as Record<string, unknown>;
        },
      },
    }),
  };
});
vi.mock("@/lib/redis-env", () => ({ redisFromEnv: () => null, redisCredentials: () => null }));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), alertChannels: () => [], sendAlert: async (alert: unknown) => (state.alerts.push(alert), []) }));
vi.mock("@/lib/stripe", async (orig) => ({
  ...(await orig<typeof import("@/lib/stripe")>()),
  stripeClient: () => ({
    webhooks: new Stripe("sk_test_placeholder").webhooks,
    checkout: { sessions: { list: async () => ({ data: state.session ? [state.session] : [] }) } },
    refunds: { list: () => ({ autoPagingToArray: async () => [] }) },
  }),
}));

import { POST } from "@/app/api/stripe/webhook/route";
import { newAccessChangeId } from "@/lib/access-changes";
import { loadRefunds } from "@/lib/enrollment-records";
import { writeAccessChange, writeEnrollmentRecord, writeHouseholdEvent, writeRefundRecord } from "@/lib/enrollment-writer";
import { householdHostKey } from "@/lib/household";
import type { LiveSession } from "@/lib/live-sessions";
import { PEOPLE_SET, personKey, setUserStateStoreForTests, type UserStateRedis } from "@/lib/user-state";
import { clearZoomCache } from "@/lib/zoom";
import { cancelZoomForRefund, liveForViewer, recordZoomPayment, zoomAfterRefund } from "@/lib/zoom-join";
import { logErrorText } from "@/lib/log-error";

const MEETING = "83212345678";
const S1 = "cs_test_aaaaaaaaaaaa";
const S2 = "cs_test_bbbbbbbbbbbb";
const S3 = "cs_test_cccccccccccc";
const PAYER = "payer@mail.net";
const OTHER = "payer-work@mail.net";
const KID = "kid@mail.net";
const SECRET = "whsec_test_secret_for_refunds";
const live = { startMs: 0, endMs: 1, topics: [], zoomRegistration: { meetingId: MEETING } } as unknown as LiveSession;
const offering = { modules: [{ live }] };

const verified = (emailAddress: string) => ({ emailAddress, verification: { status: "verified" } });
/** An account; the first address is its main one. */
function account(id: string, ...emails: string[]): User {
  const list = emails.map(verified);
  return { id, firstName: "Pat", lastName: null, privateMetadata: {}, primaryEmailAddress: list[0], emailAddresses: list };
}

/** An in-memory store with the semantics lib/user-state.ts needs. */
function memoryStore(): UserStateRedis {
  const hashes = new Map<string, Map<string, string>>();
  const people = new Set<string>();
  const hmget = async (key: string, fields: readonly string[]) => fields.map((f) => hashes.get(key)?.get(f) ?? null);
  return {
    hmget,
    hmgetMany: (keys, fields) => Promise.all(keys.map((k) => hmget(k, fields))),
    cas: async (key, changes, meta) => {
      const h = hashes.get(key) ?? new Map<string, string>();
      if (changes.some((c) => (h.get(c.field) ?? null) !== c.expected)) return false;
      hashes.set(key, h);
      for (const c of changes) if (c.next !== null) h.set(c.field, c.next);
      if (!h.has("email")) h.set("email", meta.email);
      people.add(key);
      return true;
    },
    smembers: async (set) => (set === PEOPLE_SET ? [...people] : []),
  };
}

let tmp: string;
const cwd = process.cwd();
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
  fs.writeFileSync(path.join(tmp, file), body, "utf8");
};
const pay = (email: string, stripeSession: string) => writeEnrollmentRecord("acme", { email, offering: "c", paidAt: "2026-03-01T10:00:00.000Z", stripeSession, source: "stripe" });
const addMember = (email: string, session: string, seq = 1, host?: string) =>
  writeHouseholdEvent("acme", { stripeSession: session, offering: "c", kind: "approve", email, relation: "child", at: "2026-03-02T10:00:00.000Z", by: "o@x.com", ...(host ? { host } : {}) }, seq);
const deployRefund = (stripeSession: string) => writeRefundRecord("acme", { stripeSession, offering: "c", refundedAt: "2026-03-05T00:00:00.000Z", source: "stripe" });

let zoomDown: ((call: string) => number | null) | null;
type Zoom = ReturnType<typeof fakeZoom>;
function zoomWith(emails: string[], opts: Parameters<typeof fakeZoom>[1] = {}): Zoom {
  const regs = emails.map((email, i): Reg => ({ id: `z${i}`, email, join_url: `https://zoom.us/w/1?tk=z${i}`, status: "approved" }));
  const z = fakeZoom(regs, { duplicateIs400: true, fail: (c) => zoomDown?.(c) ?? null, ...opts });
  state.zoom = z;
  return z;
}
const statuses = (z: Zoom) => Object.fromEntries(z.regs.map((r) => [r.email, r.status]));
/** The refund as the webhook handles it, before it is deployed. */
const refund = (session = S1, email = PAYER) => zoomAfterRefund("acme", "c", offering, { email, userId: "user_payer", stripeSession: session });
const open = (id: string, email: string) => {
  state.me = id;
  clearZoomCache();
  return liveForViewer("c", live, { email, isTeam: false });
};
async function charge(amountRefunded: number): Promise<number> {
  const payload = JSON.stringify({
    id: "evt_1",
    object: "event",
    type: "charge.refunded",
    created: 1_800_000_000,
    livemode: true,
    data: { object: { id: "ch_1", amount: 30000, amount_refunded: amountRefunded, refunded: amountRefunded === 30000, currency: "usd", payment_intent: "pi_1" } },
  });
  const signature = new Stripe("sk_test_placeholder").webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return (await POST(new Request("https://example.test/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": signature } }))).status;
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zoom-refund-")));
  process.chdir(tmp);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
  put(
    "acme-content/content/offerings/c/offering.yaml",
    `title: C\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    live:\n      at: 2027-03-01T17:00:00Z\n      duration: 60\n      zoom: { registration: true, meetingId: "${MEETING}" }\n    lessons:\n      - slug: l\n        title: L\n`
  );
  put("acme-content/content/offerings/c/m/l.mdx", "Hi\n");
  put("acme-users/config/students.yaml", "students:\n  - email: guest@mail.net\n    offerings: [c]\n");
  clearZoomCache();
  zoomDown = null;
  Object.assign(state, {
    alerts: [],
    users: [account("user_payer", PAYER, OTHER), account("user_kid", KID)],
    accountDown: false,
    session: { id: S1, metadata: { source: "course-platform", offering: "c", customer: "acme", user_id: "user_payer", email: PAYER, access_course: "unlimited" } },
  });
  for (const k of ["ACCOUNT_ID", "CLIENT_ID", "CLIENT_SECRET"]) vi.stubEnv(`ZOOM_${k}_ACME`, "x");
  vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubGlobal("fetch", (...a: Parameters<typeof fetch>) => state.zoom.fetch(...a));
  for (const m of ["info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  setUserStateStoreForTests(undefined);
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["Redis", "account metadata"])("a full refund, state in %s", (where) => {
  beforeEach(async () => {
    setUserStateStoreForTests(where === "Redis" ? memoryStore() : null);
    await pay(PAYER, S1);
  });

  it("cancels every verified address of the account, and nobody else's", async () => {
    const z = zoomWith([PAYER, OTHER, "someone@else.net"]);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "cancelled", "someone@else.net": "approved" });
  });

  it("an address nobody verified is left alone; one with its own access stays", async () => {
    const unverified = "typo@mail.net";
    (state.users[0] as User).emailAddresses.push({ emailAddress: unverified, verification: { status: "unverified" } });
    await pay(OTHER, S2);
    const z = zoomWith([PAYER, OTHER, unverified]);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "approved", [unverified]: "approved" });
  });

  it("a second purchase of the buyer stays, deployed or just made", async () => {
    const z = zoomWith([PAYER, OTHER]);
    await recordZoomPayment("user_payer", "c", "paid", S2);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [OTHER]: "approved" });
    await pay(PAYER, S2);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [OTHER]: "approved" });
  });

  it("cancels household members, and a lesson opened before the deploy doesn't register them again", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID]);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [KID]: "cancelled" });
    expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
    await deployRefund(S1);
    expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
    expect(statuses(z)[KID]).toBe("cancelled");
  });

  it("a member without an account here is cancelled too", async () => {
    await addMember("gran@mail.net", S1);
    const z = zoomWith(["gran@mail.net"]);
    await refund();
    expect(statuses(z)).toEqual({ "gran@mail.net": "cancelled" });
  });

  it("a member with another way in stays: a purchase (deployed or just made), a grant, another household, students.yaml", async () => {
    const people = ["own@mail.net", "new@mail.net", "grant@mail.net", "second@mail.net", "listed@mail.net"];
    state.users.push(...people.map((e, i) => account(`user_${i}`, e)));
    for (const [i, e] of people.entries()) await addMember(e, S1, i + 1);
    await pay("own@mail.net", S2);
    await recordZoomPayment("user_1", "c", "paid", "cs_test_dddddddddddd");
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: "grant@mail.net", action: "grant", at: "2026-03-03T10:00:00.000Z", by: "o@x.com", source: "platform", reason: "added" });
    await pay("neighbour@mail.net", S3);
    await addMember("second@mail.net", S3);
    put("acme-users/config/students.yaml", "students:\n  - email: listed@mail.net\n    offerings: [c]\n");
    const z = zoomWith([PAYER, ...people]);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", ...Object.fromEntries(people.map((e) => [e, "approved"])) });
    for (const [i, e] of people.entries()) expect((await open(`user_${i}`, e)).live.zoom).toBeDefined();
  });

  it("the buyer's second purchase doesn't cover the household of the refunded one", async () => {
    await addMember(KID, S1);
    await pay(PAYER, S2);
    const z = zoomWith([PAYER, KID]);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [KID]: "cancelled" });
  });

  it("a household the buyer hosts without a payment follows the buyer's access", async () => {
    await addMember(KID, householdHostKey("c", PAYER), 1, PAYER);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    await recordZoomPayment("user_payer", "c", "paid", S2);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [KID]: "approved" });
    await refund(S2);
    expect(statuses(z)).toEqual({ [PAYER]: "denied", [KID]: "denied" });
    // They pay again: the member is back with the payer, without waiting and without the host.
    await pay(PAYER, S3);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  for (const [how, opts] of [
    ["lists cancelled people as denied", { cancelledAreDenied: true }],
    ["shows them in no list and refuses to register them", { cancelledCantRegister: true }],
    ["registers them anew", {}],
  ] as const) {
    it(`bought again, or the household pays again: back in without the host (Zoom ${how})`, async () => {
      await addMember(KID, S1);
      const z = zoomWith([OTHER, PAYER, KID], opts);
      await refund();
      await deployRefund(S1);
      expect(Object.values(statuses(z))).not.toContain("approved");
      // The payer buys again; the household of the new payment has the member.
      await recordZoomPayment("user_payer", "c", "paid", S2);
      expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
      expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
      await pay(PAYER, S2);
      await addMember(KID, S2);
      expect((await open("user_kid", KID)).live.zoom).toBeDefined();
      // A denial by the host from here on stands.
      z.regs.filter((r) => r.email === KID).forEach((r) => (r.status = "denied"));
      expect((await open("user_kid", KID)).joinNote).toBe("denied");
    });

    it(`a member buys for themselves after the refund: in at once (Zoom ${how})`, async () => {
      await addMember(KID, S1);
      zoomWith([PAYER, KID], opts);
      await refund();
      await recordZoomPayment("user_kid", "c", "paid", S2);
      expect((await open("user_kid", KID)).live.zoom).toBeDefined();
    });
  }

  it("a second address that later becomes the main one and buys again gets in without the host", async () => {
    zoomWith([PAYER, OTHER], { cancelledAreDenied: true });
    await refund();
    const user = state.users[0] as User;
    user.primaryEmailAddress = user.emailAddresses[1];
    await recordZoomPayment("user_payer", "c", "paid", S2);
    expect((await open("user_payer", OTHER)).live.zoom).toBeDefined();
  });

  it("someone the host denied stays denied, through the refund and after paying again", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    z.regs[1]!.status = "denied";
    await refund();
    await pay(PAYER, S2);
    await addMember(KID, S2);
    expect((await open("user_kid", KID)).joinNote).toBe("denied");
    expect(statuses(z)[KID]).toBe("denied");
  });

  it("the webhook: Zoom fails, the refund is recorded and Stripe retries; repeating it changes nothing more", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, OTHER, KID]);
    let first = true;
    // Only the first cancellation fails: the others still go ahead.
    zoomDown = (c) => (c.startsWith("PUT") && first ? ((first = false), 500) : null);
    expect(await charge(30000)).toBe(500);
    expect(loadRefunds("acme").has(S1)).toBe(true);
    expect(Object.values(statuses(z)).sort()).toEqual(["approved", "cancelled", "cancelled"]);
    zoomDown = () => 500;
    expect(await charge(30000)).toBe(500);
    zoomDown = null;
    expect(await charge(30000)).toBe(200);
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "cancelled", [KID]: "cancelled" });
    const puts = z.calls.filter((c) => c.startsWith("PUT")).length;
    expect(await charge(30000)).toBe(200);
    expect(z.calls.filter((c) => c.startsWith("PUT")).length).toBe(puts);
  });

  it("the webhook: the course's file isn't YAML; the log and the alert say so, without its passcode", async () => {
    put("acme-content/content/offerings/c/offering.yaml", 'title: C\nlive: { zoom: { passcode: "s3cret } }\n');
    expect(await charge(30000)).toBe(500);
    expect(loadRefunds("acme").has(S1)).toBe(true);
    const logged = JSON.stringify([state.alerts, vi.mocked(console.error).mock.calls]);
    expect(state.alerts).toHaveLength(1);
    expect(logged.match(/YAMLParseError: Missing closing \\"quote at line 3, column 1:/g)).toHaveLength(2);
    expect(logged).not.toContain("s3cret");
  });

  it("a member who bought between a failed delivery and its retry stays", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID]);
    zoomDown = () => 500;
    await expect(refund()).rejects.toThrow(/HTTP 500/);
    zoomDown = null;
    await recordZoomPayment("user_kid", "c", "paid", S2);
    await refund();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [KID]: "approved" });
  });

  it("a meeting that fails, say deleted in Zoom, doesn't keep anyone in the others; the retry is still asked for", async () => {
    await addMember(KID, S1);
    const other = "83299999999";
    const two = { modules: [{ live }, { live: { ...live, zoomRegistration: { meetingId: other } } }] };
    const z = zoomWith([PAYER, OTHER, KID]);
    zoomDown = (c) => (c.includes(MEETING) ? 404 : null);
    await expect(zoomAfterRefund("acme", "c", two, { email: PAYER, userId: "user_payer", stripeSession: S1 })).rejects.toThrow();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "cancelled", [KID]: "cancelled" });
    expect(z.calls.filter((c) => c.startsWith("PUT")).every((c) => c.includes(other))).toBe(true);
  });

  it("a partial refund cancels nobody", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, OTHER, KID]);
    expect(await charge(29999)).toBe(200);
    expect(z.calls).toEqual([]);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  it("when accounts can't be read: the refund is recorded, the buyer's link is cancelled unless they have another way in, and the retry does the rest", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, OTHER, KID]);
    state.accountDown = true;
    await pay(PAYER, S2);
    await expect(refund()).rejects.toThrow("account service down");
    expect(Object.values(statuses(z))).toEqual(["approved", "approved", "approved"]);
    fs.rmSync(path.join(tmp, "acme-users/config/enrollments"), { recursive: true });
    await pay(PAYER, S1);
    expect(await charge(30000)).toBe(500);
    expect(loadRefunds("acme").has(S1)).toBe(true);
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "approved", [KID]: "approved" });
    state.accountDown = false;
    expect(await charge(30000)).toBe(200);
    expect(Object.values(statuses(z))).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  it("a course without Zoom registration: nothing to cancel, no error, also without credentials", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID]);
    vi.unstubAllEnvs();
    await zoomAfterRefund("acme", "c", { modules: [{}] }, { email: PAYER, userId: "user_payer", stripeSession: S1 });
    expect(z.calls).toEqual([]);
  });
});

it("a failed save of the state leaves a member's link for the retry", async () => {
  const store = memoryStore();
  const kid = personKey(KID);
  let down = true;
  setUserStateStoreForTests({ ...store, cas: (key, ...rest) => (down && key === kid ? Promise.reject(new Error("store refused")) : store.cas(key, ...rest)) });
  await pay(PAYER, S1);
  await addMember(KID, S1);
  const z = zoomWith([PAYER, KID]);
  await expect(refund()).rejects.toThrow("store refused");
  expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [KID]: "approved" });
  down = false;
  await refund();
  expect(statuses(z)[KID]).toBe("cancelled");
});

it("aggregate cancellation errors retain useful Zoom context without raw Redis response text", async () => {
  const store = memoryStore();
  const privateError = Object.assign(new Error("Command failed: ERR student@example.com private-state"), { name: "UpstashError" });
  setUserStateStoreForTests({ ...store, cas: async () => Promise.reject(privateError) });
  const other = "83299999999";
  const two = { modules: [{ live }, { live: { ...live, zoomRegistration: { meetingId: other } } }] };
  const z = zoomWith([PAYER]);
  zoomDown = (c) => (c.includes(MEETING) ? 502 : null);
  let error: unknown;
  try {
    await cancelZoomForRefund("acme", "c", two, PAYER, { mustRemember: true });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/HTTP 502.*UpstashError: Redis command failed/);
  expect((error as Error).message).not.toMatch(/student@example\.com|private-state|Command failed:/);
  expect(logErrorText(error)).toMatch(/HTTP 502.*UpstashError: Redis command failed/);
  expect(z.calls.some((c) => c.includes(MEETING))).toBe(true);
  expect(z.calls.some((c) => c.includes(other))).toBe(true);
  expect(statuses(z)[PAYER]).toBe("approved");
});
