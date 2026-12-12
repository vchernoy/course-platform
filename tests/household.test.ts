import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readHouseholdEvents, writeEnrollmentRecord, writeHouseholdEvent, writeRefundRecord } from "../lib/enrollment-writer";
import { emailAccessUntil, emailHasOfferingAccess, loadStudentsForCustomer } from "../lib/students";
import { kitSyncPlan } from "../lib/kit-sync";
import { hasHouseholdAccess, householdAccessRows, loadHouseholds, type EnrollmentRecord, type RefundRecord } from "../lib/enrollment-records";
import { enrollmentReport, paidRowsCsv } from "../lib/enrollments-report";
import { foldHousehold, householdHostKey, isHostKey, householdEventPath, householdEventSeq, householdProblem, householdSeats, serializeHouseholdEvent, validateHouseholdEvent, type HouseholdEvent } from "../lib/household";
import { payerRecord } from "../lib/household-payer";
import { hostedHouseholdsOf } from "../lib/household-hosted";
import { hasHostedHouseholdAccess, householdAccessFlips, hostedHouseholdRows, studentsAfterAccessChanges } from "../lib/students";
import { newAccessChangeId, type AccessChange } from "../lib/access-changes";
import { writeAccessChange } from "../lib/enrollment-writer";
import { refundBlocks } from "../lib/zoom-join";
import { validateOfferingContent } from "../lib/offerings";
import yaml from "yaml";

const S = "cs_test_aaaaaaaaaaaa";
const ev = (over: Partial<HouseholdEvent>): HouseholdEvent => ({ stripeSession: S, offering: "c", kind: "request", email: "pat@mail.net", relation: "spouse", at: "2027-03-02T10:00:00.000Z", by: "payer", ...over });
const rec = (over: Partial<EnrollmentRecord & { refund?: RefundRecord }> = {}): EnrollmentRecord & { refund?: RefundRecord } => ({
  email: "payer@mail.net",
  name: "Alex Payer",
  offering: "c",
  paidAt: "2027-03-01T10:00:00.000Z",
  stripeSession: S,
  source: "stripe",
  amount: 48000,
  currency: "usd",
  until: "2027-07-01",
  ...over,
});

describe("household members (#96)", () => {
  it("events: validated, stored without an email in the path, round-trip", () => {
    const e = ev({ email: " Pat@Mail.net " });
    const v = validateHouseholdEvent(e);
    assert.equal(v.email, "pat@mail.net");
    assert.equal(householdEventPath(v, 1), "config/household/cs_test_aaaaaaaaaaaa/0001.yaml");
    assert.equal(householdEventSeq("0012.yaml"), 12);
    assert.equal(householdEventSeq("x.yaml"), null);
    assert.throws(() => householdEventPath(v, 0));
    assert.deepEqual(validateHouseholdEvent(yaml.parse(serializeHouseholdEvent(v))), v);
    assert.throws(() => validateHouseholdEvent({ ...e, kind: "grant" }));
    assert.throws(() => validateHouseholdEvent({ ...e, relation: "cousin" }));
    assert.throws(() => validateHouseholdEvent({ ...e, stripeSession: "x" }));
    assert.throws(() => validateHouseholdEvent({ ...e, by: "someone" }));
  });

  it("fold: request → approve makes a member; decline, remove, re-request", () => {
    const h = foldHousehold([
      ev({}),
      ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }),
      ev({ email: "kid@mail.net", relation: "child", at: "2027-03-04T00:00:00.000Z" }),
      ev({ email: "kid@mail.net", relation: "child", kind: "decline", at: "2027-03-05T00:00:00.000Z", by: "owner@x.com" }),
    ]).get(S)!;
    assert.deepEqual(h.members.map((m) => [m.email, m.relation, m.requestedAt, m.approvedBy]), [["pat@mail.net", "spouse", "2027-03-02T10:00:00.000Z", "owner@x.com"]]);
    assert.deepEqual(h.pending, []);
    assert.deepEqual(h.declined.map((d) => d.email), ["kid@mail.net"]);

    const later = foldHousehold([ev({}), ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }), ev({ kind: "remove", at: "2027-03-06T00:00:00.000Z", by: "owner@x.com" })]).get(S)!;
    assert.deepEqual(later.members, []);
    // Out-of-order files are folded by time; an approve without a request (owner's direct add) works.
    const direct = foldHousehold([ev({ kind: "approve", by: "owner@x.com", email: "mom@mail.net", relation: "parent" })]).get(S)!;
    assert.deepEqual(direct.members.map((m) => [m.email, m.requestedAt]), [["mom@mail.net", undefined]]);
    // An event can't move a payment to another offering.
    const moved = foldHousehold([ev({}), ev({ offering: "other", kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" })]).get(S)!;
    assert.deepEqual(moved.members, []);
  });

  it("access: members get the payer's offering and until; a refunded or missing payment grants nothing", () => {
    const households = foldHousehold([ev({ kind: "approve", by: "owner@x.com" })]);
    assert.deepEqual(householdAccessRows([rec()], households), [{ email: "pat@mail.net", offering: "c", until: "2027-07-01", joined: "2027-03-01", payer: "payer@mail.net", approvedAt: "2027-03-02T10:00:00.000Z" }]);
    assert.deepEqual(householdAccessRows([], households), []); // refunded records aren't passed in
    assert.deepEqual(householdAccessRows([rec({ offering: "other" })], households), []);
  });

  it("a member's own refund doesn't end the access their household place gives (Zoom, #68)", () => {
    const households = foldHousehold([ev({ kind: "approve", by: "owner@x.com" })]);
    const own = rec({ email: "pat@mail.net", stripeSession: "cs_test_bbbbbbbbbbbb", refund: { stripeSession: "cs_test_bbbbbbbbbbbb", offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", amount: 1, currency: "usd", source: "stripe" } });
    assert.equal(hasHouseholdAccess([rec(), own], households, " Pat@Mail.net", "c", "2027-04-01"), true);
    assert.equal(hasHouseholdAccess([rec(), own], households, "pat@mail.net", "c", "2027-08-01"), false); // payer's access over
    assert.equal(hasHouseholdAccess([rec({ refund: own.refund! }), own], households, "pat@mail.net", "c", "2027-04-01"), false); // payer refunded
    assert.equal(hasHouseholdAccess([rec()], households, "pat@mail.net", "other", "2027-04-01"), false);
    assert.equal(hasHouseholdAccess([rec()], households, "payer@mail.net", "c", "2027-04-01"), false);
  });

  it("only the payer of a counting payment can ask", () => {
    const records = [rec(), rec({ email: "x@mail.net", stripeSession: "cs_test_bbbbbbbbbbbb" })];
    assert.equal(payerRecord(records, "c", "PAYER@mail.net")?.stripeSession, S);
    assert.equal(payerRecord(records, "c", "pat@mail.net"), null); // a household member never paid
    assert.equal(payerRecord(records, "other", "payer@mail.net"), null);
  });

  it("request rules: seats, own email, duplicates, existing access, sample domains", () => {
    const base = { payerEmail: "payer@mail.net", email: "pat@mail.net", relation: "spouse", household: undefined, seats: 1, hasAccess: false, countPending: true };
    assert.equal(householdProblem(base), null);
    assert.match(householdProblem({ ...base, seats: 0 })!, /doesn't include/);
    assert.match(householdProblem({ ...base, relation: "cousin" })!, /Choose/);
    assert.match(householdProblem({ ...base, email: "payer@mail.net" })!, /own email/);
    assert.match(householdProblem({ ...base, email: "a@example.com" })!, /real email/);
    assert.match(householdProblem({ ...base, hasAccess: true })!, /already has access/);
    const pending = foldHousehold([ev({ email: "kid@mail.net", relation: "child" })]).get(S);
    assert.match(householdProblem({ ...base, household: pending })!, /already covers one/);
    assert.match(householdProblem({ ...base, email: "kid@mail.net", household: pending })!, /already asked/);
    // The owner approving the pending one: pending requests don't use the seat.
    assert.equal(householdProblem({ ...base, email: "kid@mail.net", relation: "child", household: pending, countPending: false }), null);
    const full = foldHousehold([ev({ kind: "approve", by: "o@x.com" })]).get(S);
    assert.match(householdProblem({ ...base, email: "kid@mail.net", household: full, countPending: false })!, /already covers/);
    assert.equal(householdProblem({ ...base, email: "kid@mail.net", household: full, seats: 2, countPending: false }), null);
  });

  it("a household of a student who didn't pay: keyed by a hash, carries the host, owners only", () => {
    const key = householdHostKey("c", " Host@Mail.net ");
    assert.ok(isHostKey(key));
    assert.equal(key, householdHostKey("c", "host@mail.net"));
    assert.notEqual(key, householdHostKey("other", "host@mail.net"));
    assert.ok(!key.includes("mail"));
    const e = ev({ stripeSession: key, host: "Host@Mail.net", kind: "approve", by: "owner@x.com" });
    const v = validateHouseholdEvent(e);
    assert.equal(v.host, "host@mail.net");
    assert.equal(householdEventPath(v, 1), `config/household/${key}/0001.yaml`);
    assert.deepEqual(validateHouseholdEvent(yaml.parse(serializeHouseholdEvent(v))), v);
    assert.throws(() => validateHouseholdEvent({ ...e, host: undefined }), /host/);
    assert.throws(() => validateHouseholdEvent({ ...e, host: "someone@mail.net" }), /match/);
    assert.throws(() => validateHouseholdEvent({ ...e, offering: "other" }), /match/);
    assert.throws(() => validateHouseholdEvent({ ...e, kind: "request", by: "payer" }), /no requests/);
    assert.throws(() => validateHouseholdEvent({ ...ev({}), host: "host@mail.net" }), /only for/);
    assert.equal(foldHousehold([v]).get(key)!.host, "host@mail.net");
  });

  it("hosted members get the host's own access now; none when the host has none", () => {
    const key = householdHostKey("c", "host@mail.net");
    const households = foldHousehold([ev({ stripeSession: key, host: "host@mail.net", kind: "approve", by: "o@x.com" })]);
    const own = { students: [{ email: "Host@mail.net", offerings: ["c"], until: { c: "2027-07-01" }, recordings: { c: [{ joined: "2027-01-01" }] } }] };
    assert.deepEqual(hostedHouseholdRows(own, households, "2027-04-01"), [
      { row: { email: "pat@mail.net", offerings: ["c"], until: { c: "2027-07-01" }, recordings: { c: [{ joined: "2027-01-01" }] } }, host: "host@mail.net", approvedAt: "2027-03-02T10:00:00.000Z" },
    ]);
    assert.deepEqual(hostedHouseholdRows(own, households, "2027-08-01"), []); // host's access over
    assert.deepEqual(hostedHouseholdRows({ students: [] }, households, "2027-04-01"), []); // host has no own access (closed, or only a household place)
    assert.deepEqual(hostedHouseholdRows({ students: [{ email: "host@mail.net", offerings: ["other"] }] }, households, "2027-04-01"), []);
    assert.equal(hasHostedHouseholdAccess(own, households, " PAT@mail.net", "c", "2027-04-01"), true);
    assert.equal(hasHostedHouseholdAccess(own, households, "pat@mail.net", "other", "2027-04-01"), false);
    assert.equal(hasHostedHouseholdAccess(own, households, "pat@mail.net", "c", "2027-08-01"), false);
        // Payment households are not hosted ones.
    assert.deepEqual(hostedHouseholdRows(own, foldHousehold([ev({ kind: "approve", by: "o@x.com" })]), "2027-04-01"), []);
  });

  it("CSV: hosted members follow the payments, with the host as payer_email", () => {
    const lines = paidRowsCsv([], [{ host: "host@mail.net", until: "2027-07-01", status: "active", members: [{ email: "pat@mail.net", relation: "spouse", approvedAt: "2027-03-02T10:00:00.000Z", approvedBy: "o@x.com" }] }]).trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(lines[1], '"pat@mail.net","","household","spouse","host@mail.net","2027-03-02T10:00:00.000Z","","","","","","2027-07-01","active","",""');
  });

  it("offering.yaml householdSeats: default 1, 0 off, validated", () => {
    const o = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    assert.equal(householdSeats(validateOfferingContent(o)), 1);
    assert.equal(householdSeats(validateOfferingContent({ ...o, householdSeats: 0 })), 0);
    assert.equal(householdSeats(validateOfferingContent({ ...o, householdSeats: 3 })), 3);
    assert.throws(() => validateOfferingContent({ ...o, householdSeats: -1 }));
    assert.throws(() => validateOfferingContent({ ...o, householdSeats: 1.5 }));
  });

  it("report: members under their payment, totals, request stats, CSV row per participant", () => {
    const households = foldHousehold([
      ev({}),
      ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }),
      ev({ stripeSession: "cs_test_bbbbbbbbbbbb", email: "kid@mail.net", relation: "child" }),
    ]);
    const records = [
      rec(),
      rec({ email: "b@mail.net", stripeSession: "cs_test_bbbbbbbbbbbb", amount: 24000, listAmount: 48000, codes: ["HALF"], paidAt: "2027-03-02T00:00:00.000Z" }),
      rec({ email: "r@mail.net", stripeSession: "cs_test_rrrrrrrrrrrr", refund: { stripeSession: "cs_test_rrrrrrrrrrrr", offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" } }),
    ];
    const r = enrollmentReport("c", records, { students: [] }, "2027-03-10", households);
    assert.equal(r.counts.householdMembers, 1);
    assert.equal(r.counts.participants, 3); // two active payers + one member
    assert.deepEqual(r.gross, { usd: 48000 + 24000 + 48000 });
    assert.deepEqual(r.refunds, { usd: 48000 });
    assert.deepEqual(r.revenue, { usd: 72000 });
    assert.deepEqual(r.average, { usd: 36000 });
    assert.deepEqual(r.byDiscount, [{ id: "HALF", payments: 1, off: { usd: 24000 } }]);
    // Stacked discounts: reported as their combination, not each with the whole saving.
    const stacked = enrollmentReport("c", [rec({ amount: 8000, listAmount: 10000, discounts: ["ten-a", "ten-b"], codes: ["A"] })], { students: [] }, "2027-03-10");
    assert.deepEqual(stacked.byDiscount, [{ id: "ten-a + ten-b", payments: 1, off: { usd: 2000 } }]);
    assert.deepEqual(r.householdRequests.spouse, { asked: 1, approved: 1, declined: 0, pending: 0 });
    assert.deepEqual(r.householdRequests.child, { asked: 1, approved: 0, declined: 0, pending: 1 });
    const lines = paidRowsCsv(r.paid).trim().split("\n");
    const member = lines.find((l) => l.startsWith('"pat@mail.net"'))!;
    assert.match(member, /^"pat@mail.net","","household","spouse","payer@mail.net",/);
    assert.equal(lines.length, 1 + 3 + 1);
  });
});

describe("household events in a folder source: live state, serialized writes, access", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "household-")));
    process.chdir(tmp);
    put(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
    put(
      path.join(tmp, "acme-content/content/offerings/c/offering.yaml"),
      "title: C\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n"
    );
    put(path.join(tmp, "acme-content/content/offerings/c/m/l.mdx"), "Hi\n");
    put(path.join(tmp, "acme-users/config/students.yaml"), "students:\n  - email: helper@example.com\n    offerings: [c]\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("two changes racing for one number: the second is refused; members get access, a refund removes it", async () => {
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    let live = await readHouseholdEvents("acme", S);
    assert.deepEqual(live, { events: [], nextSeq: 1 });
    // Both owners read the same empty household, then both try to approve someone into the one seat.
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "a@x.com" }), live.nextSeq), "created");
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "b@x.com", email: "kid@mail.net", relation: "child" }), live.nextSeq), "exists");
    live = await readHouseholdEvents("acme", S);
    assert.equal(live.nextSeq, 2);
    assert.deepEqual(foldHousehold(live.events).get(S)!.members.map((m) => m.email), ["pat@mail.net"]);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    assert.equal(emailAccessUntil("pat@mail.net", "c"), "2099-01-01");
    assert.equal(emailHasOfferingAccess("kid@mail.net", "c"), false);
    await writeRefundRecord("acme", { stripeSession: S, offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" });
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
  });

  it("Close access on a payer ends their household's places; a move keeps them; a later grant reopens", async () => {
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "o@x.com" }), 1), "created");
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    const change = (over: { action: "grant" | "end"; reason: "closed" | "moved-from" | "extended"; at: string; email?: string }) =>
      writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: "payer@mail.net", by: "o@x.com", source: "platform", ...over });
    // Moved to another email: the purchase moved, the household keeps its place.
    await change({ action: "end", reason: "moved-from", at: "2027-04-01T10:00:00.000Z" });
    assert.equal(emailHasOfferingAccess("payer@mail.net", "c"), false);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    // Closed: the household loses it too.
    await change({ action: "end", reason: "closed", at: "2027-04-02T10:00:00.000Z" });
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
    // Given back: the payment covers the household again.
    await change({ action: "grant", reason: "extended", at: "2027-04-03T10:00:00.000Z" });
    assert.equal(emailHasOfferingAccess("payer@mail.net", "c"), true);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
  });

  it("Zoom: an owner's close lists the household members it ends, and a grant back the ones it reopens", async () => {
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "o@x.com" }), 1), "created");
    const end = { id: newAccessChangeId(), offering: "c", email: "payer@mail.net", by: "o@x.com", source: "platform" as const, action: "end" as const, reason: "closed" as const, at: "2027-04-02T10:00:00.000Z" };
    const flips = (pending: AccessChange[]) =>
      householdAccessFlips(loadStudentsForCustomer("acme"), studentsAfterAccessChanges("acme", pending), loadHouseholds("acme"), "c", pending.map((c) => c.email));
    assert.deepEqual(flips([end]), { ended: ["pat@mail.net"], reopened: [] });
    // A move keeps the household's place: nobody's link stops.
    assert.deepEqual(flips([{ ...end, reason: "moved-from" }, { ...end, id: newAccessChangeId(), email: "new@mail.net", action: "grant", reason: "moved-to" }]), { ended: [], reopened: [] });
    // Closing the member themselves is the caller's own change, not a household flip.
    assert.deepEqual(flips([{ ...end, email: "pat@mail.net" }]), { ended: [], reopened: [] });
    await writeAccessChange("acme", end);
    assert.deepEqual(flips([{ ...end, id: newAccessChangeId(), action: "grant", reason: "extended", at: "2027-04-03T10:00:00.000Z" }]), { ended: [], reopened: ["pat@mail.net"] });
  });

  it("after a move the household follows the new email: closing it ends their places, a grant reopens", async () => {
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "o@x.com" }), 1), "created");
    const change = (over: { action: "grant" | "end"; reason: "closed" | "moved-from" | "moved-to" | "extended"; at: string; email: string }) =>
      writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", by: "o@x.com", source: "platform", ...over });
    // "Move to another email" writes both changes at the same time by the same owner.
    const moved = "2027-04-01T10:00:00.000Z";
    await change({ action: "grant", reason: "moved-to", at: moved, email: "new@mail.net" });
    await change({ action: "end", reason: "moved-from", at: moved, email: "payer@mail.net" });
    assert.equal(emailHasOfferingAccess("new@mail.net", "c"), true);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    // Closing the new email's access ends the household's places too.
    await change({ action: "end", reason: "closed", at: "2027-04-02T10:00:00.000Z", email: "new@mail.net" });
    assert.equal(emailHasOfferingAccess("new@mail.net", "c"), false);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
    // Given back to the new email: the household is back.
    await change({ action: "grant", reason: "extended", at: "2027-04-03T10:00:00.000Z", email: "new@mail.net" });
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
  });

  it("a payment made after Close access covers its household", async () => {
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: "payer@mail.net", action: "end", reason: "closed", at: "2027-02-01T10:00:00.000Z", by: "o@x.com", source: "platform" });
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    assert.equal(await writeHouseholdEvent("acme", ev({ kind: "approve", by: "o@x.com" }), 1), "created");
    assert.equal(emailHasOfferingAccess("payer@mail.net", "c"), true);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
  });

  it("a hand-added student hosts a household: members follow the host's access, and can't host one themselves", async () => {
    const host = "helper@example.com"; // in students.yaml, no payment
    const key = householdHostKey("c", host);
    assert.deepEqual(await readHouseholdEvents("acme", key), { events: [], nextSeq: 1 });
    assert.equal(await writeHouseholdEvent("acme", { ...ev({ kind: "approve", by: "o@x.com" }), stripeSession: key, host }, 1), "created");
    const live = await readHouseholdEvents("acme", key);
    assert.equal(live.nextSeq, 2);
    assert.equal(foldHousehold(live.events).get(key)!.host, host);
    await assert.rejects(readHouseholdEvents("acme", "../x"), /not a checkout session id/);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    assert.deepEqual(hostedHouseholdsOf("acme", "c").map((h) => [h.host, h.active, h.members.map((m) => m.email)]), [[host, true, ["pat@mail.net"]]]);
    assert.ok(!loadStudentsForCustomer("acme", { household: false }).students.some((x) => x.email === "pat@mail.net"));
    // Their own refunded purchase doesn't block personal Zoom links while this place lasts (#68).
    await writeEnrollmentRecord("acme", { email: "pat@mail.net", offering: "c", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: "cs_test_pppppppppppp", source: "stripe" });
    await writeRefundRecord("acme", { stripeSession: "cs_test_pppppppppppp", offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" });
    assert.equal(refundBlocks("acme", "c", "pat@mail.net", { paid: [], refunded: ["cs_test_pppppppppppp"] }), false);
    // A member of that household hosting their own: grants nothing (no chains).
    const chained = householdHostKey("c", "pat@mail.net");
    await writeHouseholdEvent("acme", { ...ev({ kind: "approve", by: "o@x.com", email: "kid@mail.net", relation: "child" }), stripeSession: chained, host: "pat@mail.net" }, 1);
    assert.equal(emailHasOfferingAccess("kid@mail.net", "c"), false);
    // The owner closes the host's access: the member loses it too.
    const at = new Date().toISOString();
    await writeAccessChange("acme", { id: newAccessChangeId(), offering: "c", email: host, action: "end", at, by: "o@x.com", source: "platform", reason: "closed" });
    assert.equal(emailHasOfferingAccess(host, "c"), false);
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
    assert.equal(hostedHouseholdsOf("acme", "c")[0]!.active, false);
    assert.equal(refundBlocks("acme", "c", "pat@mail.net", { paid: [], refunded: ["cs_test_pppppppppppp"] }), true);
  });

  it("household members have access, but never go into the mailing-list import", async () => {
    await writeEnrollmentRecord("acme", { email: "payer@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: S, source: "stripe" });
    await writeHouseholdEvent("acme", ev({ kind: "approve", by: "a@x.com" }), 1);
    // A discount group by course history would otherwise pull them in.
    put(path.join(tmp, "acme-users/config/discounts.yaml"), "groups:\n  past:\n    offerings: [c]\ndiscounts: []\n");
    assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    assert.ok(loadStudentsForCustomer("acme").students.some((x) => x.email === "pat@mail.net"));
    // Same recordings window as the payer: joined on the payment day.
    assert.deepEqual(loadStudentsForCustomer("acme").students.find((x) => x.email === "pat@mail.net")?.recordings, { c: [{ joined: "2027-03-01" }] });
    assert.ok(!loadStudentsForCustomer("acme", { household: false }).students.some((x) => x.email === "pat@mail.net"));
    assert.ok(!kitSyncPlan("acme").has("pat@mail.net"));
  });
});

describe("household events in a GitHub source: read now, not from the deploy", () => {
  let tmp: string;
  const origCwd = process.cwd();
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "household-gh-")));
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        path: data\n        tokenEnv: GITHUB_TOKEN_ACME\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "ghp_writer" };

  it("lists and reads the payment's event files with the write token", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("?ref=main") && url.includes(`/household/${S}?`)) {
        return Response.json([{ name: "0001.yaml", type: "file" }, { name: "notes.md", type: "file" }, { name: "0003.yaml", type: "file" }]);
      }
      if (url.includes("0001.yaml")) return new Response(serializeHouseholdEvent(ev({})));
      if (url.includes("0003.yaml")) return new Response(serializeHouseholdEvent(ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "o@x.com" })));
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const live = await readHouseholdEvents("acme", S, { fetch: fake, env });
    assert.equal(live.nextSeq, 4);
    assert.equal(live.events.length, 2);
    assert.equal(urls[0], `https://api.github.com/repos/acme/users/contents/data/config/household/${S}?ref=main`);
    const none = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    assert.deepEqual(await readHouseholdEvents("acme", S, { fetch: none, env }), { events: [], nextSeq: 1 });
    await assert.rejects(readHouseholdEvents("acme", S, { fetch: none, env: {} }), /not set/);
  });
});

describe("household result messages", () => {
  it("shows only known texts for problem codes, never text from the URL", async () => {
    const { householdProblemText, householdProblemCode, HOUSEHOLD_PROBLEMS } = await import("../lib/household");
    const { householdResultText } = await import("../lib/admin-messages");
    assert.equal(householdProblemText("problem:busy"), HOUSEHOLD_PROBLEMS.busy);
    assert.equal(householdProblemText("problem:Your account is locked. Call +1 555 0100"), null);
    assert.equal(householdProblemText("problem:toString"), null);
    assert.equal(householdProblemText("sent"), null);
    assert.equal(householdResultText("problem:Pay again at evil.example"), "Something went wrong; nothing was changed.");
    assert.equal(householdResultText("problem:not-pending"), HOUSEHOLD_PROBLEMS["not-pending"]);
    const base = { payerEmail: "payer@mail.net", email: "kid@mail.net", relation: "child", household: undefined, seats: 2, hasAccess: false, countPending: true };
    assert.equal(householdProblemCode({ ...base, hasAccess: true }), "has-access");
    assert.equal(householdProblemText(`problem:${householdProblemCode({ ...base, seats: 0 })}`), HOUSEHOLD_PROBLEMS["no-seats"]);
  });
});
