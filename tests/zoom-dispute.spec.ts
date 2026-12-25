/**
 * A card dispute of a payment, from Stripe's event to who gets in (lib/disputes.ts, lib/zoom-join.ts
 * zoomAfterDispute): an open one pauses the buyer's access and their household's, a win gives it all
 * back, their Zoom links too, a loss ends it like a full refund. Through the real webhook, on real
 * record files, with a fake Zoom and fake accounts, with and without Redis.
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
  cookie: "",
  delivered: true,
  alerts: [] as { title: string; details?: Record<string, string | undefined> }[],
  zoom: null as unknown as { fetch: typeof fetch },
  session: null as null | { id: string; metadata: Record<string, string> },
}));

vi.mock("@clerk/nextjs/server", () => {
  const all = () => state.users as User[];
  return {
    auth: async () => ({ userId: state.me }),
    currentUser: async () => all().find((u) => u.id === state.me) ?? null,
    clerkClient: async () => ({
      users: {
        getUser: async (id: string) => {
          if (state.accountDown) throw new Error("account service down");
          const u = all().find((x) => x.id === id);
          if (!u) throw Object.assign(new Error("Not Found"), { status: 404 });
          return u;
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
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "cp_paid_c" ? { value: state.cookie } : undefined) }) }));
vi.mock("@/lib/alerts", async (orig) => ({
  ...(await orig<typeof import("@/lib/alerts")>()),
  alertChannels: () => ["slack"],
  sendAlert: async (a: (typeof state.alerts)[number]) => {
    state.alerts.push(a);
    return state.delivered ? ["slack"] : [];
  },
}));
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
import { hasPaidAccessGrant } from "@/lib/authz";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { signGrant } from "@/lib/paid-access-grant";
import { emailHasOfferingAccess } from "@/lib/students";
import { writeAccessChange, writeEnrollmentRecord, writeHouseholdEvent } from "@/lib/enrollment-writer";
import { householdHostKey } from "@/lib/household";
import type { LiveSession } from "@/lib/live-sessions";
import { PEOPLE_SET, personKey, setUserStateStoreForTests, type UserStateRedis } from "@/lib/user-state";
import { clearZoomCache } from "@/lib/zoom";
import { liveForViewer, recordZoomPayment } from "@/lib/zoom-join";

const MEETING = "83212345678";
const S1 = "cs_test_aaaaaaaaaaaa";
const S2 = "cs_test_bbbbbbbbbbbb";
const S3 = "cs_test_cccccccccccc";
const PAYER = "payer@mail.net";
const OTHER = "payer-work@mail.net";
const KID = "kid@mail.net";
const SECRET = "whsec_test_secret_for_refunds";
const live = { startMs: 0, endMs: 1, topics: [], zoomRegistration: { meetingId: MEETING } } as unknown as LiveSession;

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

let zoomDown: ((call: string) => number | null) | null;
type Zoom = ReturnType<typeof fakeZoom>;
function zoomWith(emails: string[], opts: Parameters<typeof fakeZoom>[1] = {}): Zoom {
  const regs = emails.map((email, i): Reg => ({ id: `z${i}`, email, join_url: `https://zoom.us/w/1?tk=z${i}`, status: "approved" }));
  const z = fakeZoom(regs, { duplicateIs400: true, fail: (c) => zoomDown?.(c) ?? null, ...opts });
  state.zoom = z;
  return z;
}
const statuses = (z: Zoom) => Object.fromEntries(z.regs.map((r) => [r.email, r.status]));
const open = (id: string, email: string) => {
  state.me = id;
  clearZoomCache();
  return liveForViewer("c", live, { email, isTeam: false });
};
type Kind = "created" | "funds_withdrawn" | "closed" | "refunded";
/** Stripe's event as the webhook gets it. `at`: when it happened (seconds after a fixed start). */
async function event(kind: Kind, status: string, over: Record<string, unknown> = {}, at = kind === "closed" || kind === "refunded" ? 1000 : 0): Promise<number> {
  const type = kind === "refunded" ? "charge.refunded" : `charge.dispute.${kind}`;
  const object =
    kind === "refunded"
      ? { id: "ch_1", amount: 30000, amount_refunded: 30000, refunded: true, currency: "usd", payment_intent: "pi_1" }
      : { id: "dp_1", amount: 30000, currency: "usd", reason: "fraudulent", status, payment_intent: "pi_1", evidence_details: { due_by: 1_800_500_000 }, ...over };
  const payload = JSON.stringify({ id: `evt_${kind}_${object.id}_${at}`, object: "event", type, created: 1_800_000_000 + at, livemode: true, data: { object } });
  const signature = new Stripe("sk_test_placeholder").webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return (await POST(new Request("https://example.test/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": signature } }))).status;
}
const opened = (over: Record<string, unknown> = {}) => event("created", "needs_response", over);
const withdrawn = (status = "needs_response", over: Record<string, unknown> = {}, at = 0) => event("funds_withdrawn", status, over, at);
const won = (over: Record<string, unknown> = {}) => event("closed", "won", over);
const lost = (over: Record<string, unknown> = {}) => event("closed", "lost", over);
/** What the deployed site says: the files are read as they are, so writing one deploys it here. */
const access = (email: string) => emailHasOfferingAccess(email, "c");
/** Hides what the webhook wrote, as before the deploy that brings it; the live state alone decides. */
const undeploy = () => fs.rmSync(path.join(tmp, "acme-users/config/disputes"), { recursive: true, force: true });
const files = () => (fs.existsSync(path.join(tmp, "acme-users/config/disputes")) ? (fs.readdirSync(path.join(tmp, "acme-users/config/disputes"), { recursive: true }) as string[]).filter((f) => f.endsWith(".yaml")).sort() : []);
/** The post-payment pass in this browser. */
async function pass(session = S1): Promise<boolean> {
  state.me = "user_payer";
  state.cookie = signGrant(SECRET, "c", "user_payer", Math.floor(Date.now() / 1000) + 3600, session);
  return hasPaidAccessGrant("c");
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zoom-dispute-")));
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
    users: [account("user_payer", PAYER, OTHER), account("user_kid", KID)],
    accountDown: false,
    delivered: true,
    alerts: [],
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

describe.each(["Redis", "account metadata"])("a card dispute, state in %s", (where) => {
  beforeEach(async () => {
    setUserStateStoreForTests(where === "Redis" ? memoryStore() : null);
    await pay(PAYER, S1);
  });

  for (const [how, opts] of [
    ["lists cancelled people as denied", { cancelledAreDenied: true }],
    ["shows them in no list and refuses to register them", { cancelledCantRegister: true }],
    ["registers them anew", {}],
  ] as const) {
    it(`opened, then won: everyone out, then everyone back in with a Zoom link, without the host (Zoom ${how})`, async () => {
      await addMember(KID, S1);
      const z = zoomWith([OTHER, PAYER, KID, "someone@else.net"], opts);
      expect([access(PAYER), access(KID), await pass()]).toEqual([true, true, true]);
      expect(await opened()).toBe(200);
      expect([access(PAYER), access(KID), await pass()]).toEqual([false, false, false]);
      const during = statuses(z);
      expect(during["someone@else.net"]).toBe("approved");
      for (const e of [PAYER, OTHER, KID]) expect(during[e]).not.toBe("approved");
      expect((await open("user_payer", PAYER)).joinNote).toBe("unavailable");
      expect((await open("user_kid", KID)).joinNote).toBe("unavailable");

      expect(await won()).toBe(200);
      expect([access(PAYER), access(KID), await pass()]).toEqual([true, true, true]);
      expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
      expect((await open("user_kid", KID)).live.zoom).toBeDefined();
      expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened", "Payment dispute won"]);
      expect(state.alerts[0]!.details!["What happens"]).toContain("paused");
      expect(state.alerts[1]!.details!["What happens"]).toContain("given back");
      expect(JSON.stringify(state.alerts)).not.toContain("@");
      expect(files()).toEqual([`${S1}/dp_1-open.yaml`, `${S1}/dp_1-won-20270115T081640Z.yaml`]);
    });
  }

  it("before the deploy, the live state alone closes and reopens the pass and the Zoom links", async () => {
    await addMember(KID, S1);
    zoomWith([PAYER, KID], { cancelledAreDenied: true });
    await opened();
    undeploy();
    expect(await pass()).toBe(false);
    expect((await open("user_payer", PAYER)).joinNote).toBe("unavailable");
    expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
    // The files still say "open" (the win isn't deployed): the live state is ahead of them.
    await won();
    fs.rmSync(path.join(tmp, `acme-users/config/disputes/${S1}/dp_1-won-20270115T081640Z.yaml`));
    await opened();
    expect(files()).toEqual([`${S1}/dp_1-open.yaml`]);
    expect(await pass()).toBe(true);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  it("a payment disputed before its own record is deployed gives no link and no pass; the win gives both", async () => {
    fs.rmSync(path.join(tmp, "acme-users/config/enrollments"), { recursive: true });
    zoomWith([PAYER], { cancelledAreDenied: true });
    await recordZoomPayment("user_payer", "c", "paid", S1);
    await opened();
    expect([await pass(), (await open("user_payer", PAYER)).joinNote]).toEqual([false, "unavailable"]);
    await won();
    expect(await pass()).toBe(true);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
  });

  it("an inquiry and a prevented dispute change no access, opened or closed; the owner hears", async () => {
    const z = zoomWith([PAYER]);
    expect(await event("created", "warning_needs_response")).toBe(200);
    expect(await event("closed", "warning_closed")).toBe(200);
    expect(await event("created", "prevented")).toBe(200);
    expect(await withdrawn("prevented")).toBe(200);
    expect(files()).toEqual([]);
    expect(await event("closed", "prevented")).toBe(200);
    expect([access(PAYER), await pass(), z.calls, files()]).toEqual([true, true, [], [`${S1}/dp_1-won-20270115T081640Z.yaml`]]);
    expect(state.alerts).toHaveLength(4);
    for (const a of state.alerts) expect(a.details!["What happens"]).toContain("The platform changed nothing");
  });

  for (const status of ["needs_response", "warning_needs_response"])
    it(`an inquiry that turns into a dispute without a new "created" pauses when the money is taken (status ${status}), and the owner hears once`, async () => {
      await addMember(KID, S1);
      const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
      expect(await event("created", "warning_needs_response")).toBe(200);
      expect([access(PAYER), files()]).toEqual([true, []]);
      expect(await withdrawn(status, {}, 500)).toBe(200);
      expect([access(PAYER), access(KID), await pass(), statuses(z)]).toEqual([false, false, false, { [PAYER]: "denied", [KID]: "denied" }]);
      expect(state.alerts.map((a) => a.title)).toEqual(["Payment inquiry opened", "Payment dispute opened"]);
      expect(state.alerts[1]!.details!["Answer by"]).toBeDefined();
      expect(state.alerts[1]!.details!["What happens"]).toContain("paused");
      // Closed without a decision after all: the pause ends.
      expect(await event("closed", status === "needs_response" ? "won" : "warning_closed")).toBe(200);
      expect([access(PAYER), access(KID), await pass()]).toEqual([true, true, true]);
      expect(state.alerts.at(-1)!.details!["What happens"]).toContain("given back");
    });

  it("an ordinary dispute sends both events, in any order: one pause, one alert; the first one's retry still sends it", async () => {
    zoomWith([PAYER]);
    await opened();
    await withdrawn();
    await withdrawn();
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened"]);
    state.alerts = [];
    state.delivered = false;
    expect(await withdrawn("needs_response", { id: "dp_2" })).toBe(500);
    state.alerts = [];
    state.delivered = true;
    expect(await opened({ id: "dp_2" })).toBe(200);
    expect(state.alerts).toEqual([]);
    expect(await withdrawn("needs_response", { id: "dp_2" })).toBe(200);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened"]);
    expect(files()).toEqual([`${S1}/dp_1-open.yaml`, `${S1}/dp_2-open.yaml`]);
  });

  it("money taken before the decision, heard after it, changes nothing and tells nobody", async () => {
    const z = zoomWith([PAYER]);
    await won();
    state.alerts = [];
    for (const status of ["needs_response", "won", "lost", "prevented"]) expect(await withdrawn(status, {}, 500)).toBe(200);
    for (const status of ["won", "prevented"]) expect(await withdrawn(status, {}, 2000)).toBe(200);
    expect(await opened()).toBe(200);
    expect([access(PAYER), await pass(), statuses(z)[PAYER], state.alerts]).toEqual([true, true, "approved", []]);
  });

  for (const status of ["needs_response", "lost"])
    it(`money taken again after a win (status ${status}): the owner hears, access stays until a loss says otherwise`, async () => {
      const z = zoomWith([PAYER]);
      await opened();
      await won();
      state.alerts = [];
      state.delivered = false;
      expect(await withdrawn(status, {}, 2000)).toBe(500);
      state.alerts = [];
      state.delivered = true;
      expect(await withdrawn(status, {}, 2000)).toBe(200);
      expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute: money withdrawn again"]);
      expect(state.alerts[0]!.details!["What happens"]).toContain("access stays as it was");
      expect([access(PAYER), await pass()]).toEqual([true, true]);
      await event("closed", "lost", {}, 3000);
      expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute: money withdrawn again", "Payment dispute lost"]);
      expect([access(PAYER), await pass()]).toEqual([false, false]);
      // After the loss, that is old news.
      expect(await withdrawn(status, {}, 2500)).toBe(200);
      expect(state.alerts).toHaveLength(2);
      expect(z.regs[0]!.status).toBe("cancelled");
    });

  it("prevented, heard before 'opened' and the money taken: nothing ever pauses, and no alert says that access was given back", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID]);
    state.delivered = false;
    expect(await event("closed", "prevented")).toBe(500);
    state.alerts = [];
    state.delivered = true;
    expect(await event("closed", "prevented")).toBe(200);
    expect(await opened()).toBe(200);
    expect(await withdrawn()).toBe(200);
    expect([access(PAYER), access(KID), await pass(), statuses(z)]).toEqual([true, true, true, { [PAYER]: "approved", [KID]: "approved" }]);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute prevented"]);
    expect(state.alerts[0]!.details!["What happens"]).toContain("The platform changed nothing");
  });

  it("an inquiry closed before the dispute it became is heard of doesn't stop the pause", async () => {
    zoomWith([PAYER]);
    expect(await event("closed", "warning_closed")).toBe(200);
    expect(files()).toEqual([]);
    expect(await withdrawn("needs_response", {}, 2000)).toBe(200);
    expect(access(PAYER)).toBe(false);
  });

  it("an inquiry heard after the dispute it became: no alert says that nothing changed while access is paused", async () => {
    zoomWith([PAYER]);
    expect(await withdrawn("warning_needs_response", {}, 500)).toBe(200);
    for (const status of ["warning_needs_response", "warning_under_review"]) expect(await event("created", status)).toBe(200);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened"]);
    expect(access(PAYER)).toBe(false);
    // Closed, its status undecided: the alert says what stands.
    expect(await event("closed", "under_review")).toBe(200);
    expect(state.alerts.at(-1)!.details!["What happens"]).toContain("paused");
  });

  it("opened as lost, then closed as lost, in any order: one alert, and the retry of the event that sends it still does", async () => {
    zoomWith([PAYER]);
    const openedLost = (id: string) => event("created", "lost", { id });
    const titles = () => state.alerts.map((a) => a.title);
    await openedLost("dp_1");
    await lost();
    expect(titles()).toEqual(["Payment dispute lost"]);
    state.alerts = [];
    await lost({ id: "dp_2" });
    await openedLost("dp_2");
    expect(titles()).toEqual(["Payment dispute lost"]);
    for (const [first, second] of [
      [() => openedLost("dp_3"), () => lost({ id: "dp_3" })],
      [() => lost({ id: "dp_4" }), () => openedLost("dp_4")],
    ] as const) {
      state.delivered = false;
      expect(await first()).toBe(500);
      state.alerts = [];
      state.delivered = true;
      expect(await second()).toBe(200);
      expect(titles()).toEqual([]);
      expect(await first()).toBe(200);
      expect(titles()).toEqual(["Payment dispute lost"]);
    }
  });

  it("won, lost and won again: the last decision stands, also when an earlier event is sent again", async () => {
    await addMember(KID, S1);
    zoomWith([PAYER, KID], { cancelledAreDenied: true });
    await opened();
    await won();
    await event("closed", "lost", {}, 2000);
    expect([access(PAYER), access(KID), await pass()]).toEqual([false, false, false]);
    await event("closed", "won", {}, 3000);
    await event("closed", "lost", {}, 2000);
    await won();
    expect([access(PAYER), access(KID), await pass()]).toEqual([true, true, true]);
    expect(files()).toHaveLength(4);
    expect(loadAllEnrollmentRecords("acme")[0]!.refund).toBeUndefined();
    undeploy();
    expect(await pass()).toBe(true);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  it("'opened' heard after a win that isn't deployed: a household member who was never paused keeps the link", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    await won();
    // The deployed files lack the win; the buyer's live state has it, the member's has nothing.
    undeploy();
    const calls = z.calls.length;
    expect(await opened()).toBe(200);
    expect([statuses(z), z.calls.length]).toEqual([{ [PAYER]: "approved", [KID]: "approved" }, calls]);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  it("prevented after a pause ends it", async () => {
    zoomWith([PAYER], { cancelledAreDenied: true });
    await opened();
    expect(await event("closed", "prevented")).toBe(200);
    expect([access(PAYER), await pass()]).toEqual([true, true]);
    expect(state.alerts.at(-1)).toMatchObject({ title: "Payment dispute prevented" });
    expect(state.alerts.at(-1)!.details!["What happens"]).toContain("given back");
  });

  it("access moved to another email or extended by hand stays, and the alert says so", async () => {
    zoomWith([PAYER]);
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: PAYER, action: "grant", at: "2026-03-03T10:00:00.000Z", by: "o@x.com", source: "platform", reason: "extended" });
    for (const send of [opened, lost]) {
      await send();
      expect(access(PAYER)).toBe(true);
      expect(state.alerts.at(-1)!.details!["What happens"]).toContain("extended by hand stays open");
    }
    await event("closed", "won", {}, 5000);
    expect(state.alerts.at(-1)!.details!["What happens"]).not.toContain("extended by hand");
  });

  it("lost: closed for good; opened as lost, or an inquiry closed as lost, is the same", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, OTHER, KID]);
    expect(await event("created", "lost")).toBe(200);
    expect([access(PAYER), access(KID), await pass()]).toEqual([false, false, false]);
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [OTHER]: "cancelled", [KID]: "cancelled" });
    expect(await lost()).toBe(200);
    expect(loadAllEnrollmentRecords("acme")[0]!.refund).toMatchObject({ dispute: "dp_1", amount: 30000 });
    undeploy();
    expect(await pass()).toBe(false);
    expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
  });

  it("a part of the amount disputed pauses the whole payment", async () => {
    zoomWith([PAYER]);
    await opened({ amount: 100 });
    expect(access(PAYER)).toBe(false);
  });

  it("the same event twice changes nothing more; a win stays a win when 'opened' comes late or again", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID]);
    await opened();
    const puts = () => z.calls.filter((c) => c.startsWith("PUT")).length;
    const n = puts();
    expect(await opened()).toBe(200);
    expect(puts()).toBe(n);
    await won();
    await won();
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
    const after = puts();
    expect(await opened()).toBe(200);
    expect([access(PAYER), access(KID), await pass(), puts()]).toEqual([true, true, true, after]);
  });

  it("'closed' first, 'opened' after it: a win never pauses, a loss stays lost", async () => {
    const z = zoomWith([PAYER]);
    await won();
    await opened();
    expect([access(PAYER), await pass(), statuses(z)[PAYER]]).toEqual([true, true, "approved"]);
    await lost({ id: "dp_2" });
    await opened({ id: "dp_2" });
    expect([access(PAYER), await pass(), statuses(z)[PAYER]]).toEqual([false, false, "cancelled"]);
  });

  it("two disputes on one payment: access returns only when both are won", async () => {
    zoomWith([PAYER], { cancelledAreDenied: true });
    await opened();
    await opened({ id: "dp_2" });
    await won();
    expect([access(PAYER), await pass(), (await open("user_payer", PAYER)).joinNote]).toEqual([false, false, "unavailable"]);
    await won({ id: "dp_2" });
    expect([access(PAYER), await pass()]).toEqual([true, true]);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
  });

  it("a loss overturned later opens access again", async () => {
    zoomWith([PAYER], { cancelledAreDenied: true });
    await opened();
    await lost();
    await event("closed", "won", {}, 9000);
    expect([access(PAYER), await pass()]).toEqual([true, true]);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
  });

  it("another way in stays: a second payment, a grant, students.yaml, someone else's household", async () => {
    const people = ["own@mail.net", "new@mail.net", "grant@mail.net", "second@mail.net", "listed@mail.net"];
    (state.users as User[]).push(...people.map((e, i) => account(`user_${i}`, e)));
    for (const [i, e] of people.entries()) await addMember(e, S1, i + 1);
    await pay("own@mail.net", S2);
    await recordZoomPayment("user_1", "c", "paid", "cs_test_dddddddddddd");
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: "grant@mail.net", action: "grant", at: "2026-03-03T10:00:00.000Z", by: "o@x.com", source: "platform", reason: "added" });
    await pay("neighbour@mail.net", S3);
    await addMember("second@mail.net", S3);
    put("acme-users/config/students.yaml", "students:\n  - email: listed@mail.net\n    offerings: [c]\n");
    const z = zoomWith([PAYER, ...people]);
    await opened();
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", ...Object.fromEntries(people.map((e) => [e, "approved"])) });
    for (const e of people.filter((p) => p !== "new@mail.net")) expect(access(e)).toBe(true);
    for (const [i, e] of people.entries()) expect((await open(`user_${i}`, e)).live.zoom).toBeDefined();
  });

  it("the buyer's second payment keeps the buyer, not the household of the disputed one", async () => {
    await addMember(KID, S1);
    await pay(PAYER, S2);
    const z = zoomWith([PAYER, OTHER, KID]);
    await opened();
    expect([access(PAYER), access(KID), await pass(S2)]).toEqual([true, false, true]);
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [OTHER]: "approved", [KID]: "cancelled" });
  });

  it("access the owner gives by hand meanwhile works, and stays after a loss", async () => {
    zoomWith([PAYER], { cancelledAreDenied: true });
    await opened();
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: PAYER, action: "grant", at: "2027-02-03T10:00:00.000Z", by: "o@x.com", source: "platform", reason: "added" });
    expect(access(PAYER)).toBe(true);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
    await lost();
    expect(access(PAYER)).toBe(true);
  });

  it("a household the buyer hosts without a payment pauses and returns with the buyer", async () => {
    await addMember(KID, householdHostKey("c", PAYER), 1, PAYER);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    await opened();
    expect([access(KID), statuses(z)[KID]]).toEqual([false, "denied"]);
    // Also before the deploy that brings the dispute.
    undeploy();
    expect((await open("user_kid", KID)).joinNote).toBe("unavailable");
    await won();
    expect(access(KID)).toBe(true);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
  });

  it("a refund of the buyer's other payment, while this one is disputed, leaves them no way in; the win brings them back", async () => {
    await pay(PAYER, S2);
    const z = zoomWith([PAYER], { cancelledAreDenied: true });
    await opened();
    const first = state.session!;
    state.session = { ...first, id: S2 };
    await event("refunded", "");
    expect([access(PAYER), statuses(z)[PAYER]]).toEqual([false, "denied"]);
    state.session = first;
    await won();
    expect(access(PAYER)).toBe(true);
    expect((await open("user_payer", PAYER)).live.zoom).toBeDefined();
  });

  it("a refund during a dispute outlives a win", async () => {
    const z = zoomWith([PAYER]);
    await opened();
    await event("refunded", "");
    await won();
    expect([access(PAYER), await pass(), (await open("user_payer", PAYER)).joinNote]).toEqual([false, false, "unavailable"]);
    expect(statuses(z)[PAYER]).toBe("cancelled");
  });

  it("someone the host denied in Zoom stays denied through a dispute", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    z.regs[1]!.status = "denied";
    await opened();
    await won();
    expect((await open("user_kid", KID)).joinNote).toBe("denied");
  });

  it("not our payment, or a course that isn't here: nobody's access changes", async () => {
    const z = zoomWith([PAYER]);
    const ours = state.session!;
    state.session = { id: S1, metadata: { source: "another-app" } };
    expect(await opened()).toBe(200);
    state.session = null;
    expect(await opened()).toBe(200);
    expect(state.alerts).toEqual([]);
    state.session = { ...ours, metadata: { ...ours.metadata, offering: "gone" } };
    expect(await opened()).toBe(200);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened"]);
    expect([files(), z.calls, access(PAYER)]).toEqual([[], [], true]);
  });

  it("the record can't be written: 500, nothing half done; Stripe's retry does it all", async () => {
    const z = zoomWith([PAYER]);
    put("acme-users/config/disputes", "in the way");
    expect(await opened()).toBe(500);
    expect([await pass(), statuses(z)[PAYER], state.alerts.map((a) => a.title)]).toEqual([true, "approved", ["Payment dispute: access not updated"]]);
    fs.rmSync(path.join(tmp, "acme-users/config/disputes"));
    expect(await opened()).toBe(200);
    expect([access(PAYER), await pass(), statuses(z)[PAYER]]).toEqual([false, false, "cancelled"]);
    expect(state.alerts.map((a) => a.title).filter((t) => t === "Payment dispute opened")).toHaveLength(1);
  });

  it("accounts or Zoom down: 500, and the retry finishes; the same for the win", async () => {
    await addMember(KID, S1);
    const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
    state.accountDown = true;
    expect(await opened()).toBe(500);
    expect(files()).toHaveLength(1);
    expect(statuses(z)).toEqual({ [PAYER]: "approved", [KID]: "approved" });
    state.accountDown = false;
    zoomDown = () => 500;
    expect(await opened()).toBe(500);
    expect(state.alerts.at(-1)!.details!["What happens"]).toContain("The dispute is recorded");
    zoomDown = null;
    expect(await opened()).toBe(200);
    expect(statuses(z)).toEqual({ [PAYER]: "denied", [KID]: "denied" });
    state.accountDown = true;
    expect(await won()).toBe(500);
    state.accountDown = false;
    expect(await won()).toBe(200);
    expect((await open("user_kid", KID)).live.zoom).toBeDefined();
    expect(state.alerts.map((a) => a.title).filter((t) => !t.includes("access not updated"))).toEqual(["Payment dispute opened", "Payment dispute won"]);
  });

  it("the alert isn't accepted: 500 after access is paused, and the retry only sends it", async () => {
    const z = zoomWith([PAYER]);
    state.delivered = false;
    expect(await opened()).toBe(500);
    expect([access(PAYER), statuses(z)[PAYER]]).toEqual([false, "cancelled"]);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened", "Payment dispute: details not sent"]);
    state.delivered = true;
    expect(await opened()).toBe(200);
  });

  it("a buyer whose account is gone: the household still follows", async () => {
    await addMember(KID, S1);
    state.users = [account("user_kid", KID)];
    const z = zoomWith([PAYER, KID]);
    expect(await opened()).toBe(200);
    expect(statuses(z)).toEqual({ [PAYER]: "cancelled", [KID]: "cancelled" });
  });

  it("a course without Zoom registration: the pass follows, Zoom is never asked", async () => {
    put("acme-content/content/offerings/c/offering.yaml", "title: C\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n");
    const z = zoomWith([PAYER]);
    expect(await opened()).toBe(200);
    expect(await pass()).toBe(false);
    expect(await won()).toBe(200);
    expect([await pass(), z.calls]).toEqual([true, []]);
  });
});

it("a cancellation that can't be remembered isn't made: the link stays until Stripe's retry, so a win can give it back", async () => {
  const store = memoryStore();
  const kid = personKey(KID);
  let refuse = true;
  // The dispute's mark is saved, the note of the cancelled registration isn't.
  setUserStateStoreForTests({
    ...store,
    cas: (key, changes, meta) => (refuse && key === kid && changes.some((c) => c.next?.includes("cancelled")) ? Promise.reject(new Error("store refused")) : store.cas(key, changes, meta)),
  });
  await pay(PAYER, S1);
  await addMember(KID, S1);
  const z = zoomWith([PAYER, KID], { cancelledAreDenied: true });
  expect(await opened()).toBe(500);
  expect(statuses(z)).toEqual({ [PAYER]: "denied", [KID]: "approved" });
  refuse = false;
  expect(await opened()).toBe(200);
  expect(statuses(z)[KID]).toBe("denied");
  await won();
  expect((await open("user_kid", KID)).live.zoom).toBeDefined();
});
