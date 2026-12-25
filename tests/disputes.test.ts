/**
 * Card disputes as records (lib/disputes.ts) and what reads them: who has access, which discounts and
 * credits count as used, the owner's reports and the referral reward. The webhook, the live state and
 * Zoom: zoom-dispute.spec.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { codeLinkRows } from "../lib/code-link-stats";
import { discountUses } from "../lib/discounts-load";
import { disputeHolds, disputeRecordPath, disputeStateOf, serializeDisputeRecord, validateDisputeRecord, type DisputeRecord, type DisputeState } from "../lib/disputes";
import { rewardsFor, validateReferralSettings } from "../lib/referral-settings";
import { loadAllEnrollmentRecords, loadEnrollmentRecords, loadHouseholds, usedCreditIds } from "../lib/enrollment-records";
import { disputesWon, writeDisputeRecord, writeEnrollmentRecord, writeHouseholdEvent, writeRefundRecord } from "../lib/enrollment-writer";
import { enrollmentReport, paidRowsCsv } from "../lib/enrollments-report";
import { grantRevoked, GRANT_TTL_SECONDS } from "../lib/paid-access-grant";
import { accessPausedByDispute } from "../lib/paused-access";
import { referralReport } from "../lib/referrals";
import { cashbackCandidates, referralRewards } from "../lib/referral-rewards";
import { buildRoster } from "../lib/roster";
import { filterRoster, parseRosterFilters } from "../lib/roster-filter";
import { emailHasOfferingAccess, loadStudentsForCustomer } from "../lib/students";
import { liveDisputes, zoomPayments } from "../lib/zoom";
import { disputePatch } from "../lib/zoom-join";
import { mergeStateField } from "../lib/user-state";

const S1 = "cs_test_aaaaaaaaaaaa";
const S2 = "cs_test_bbbbbbbbbbbb";
const REFERRER = "user_REFERRER0001";
const rules = rewardsFor(validateReferralSettings({ rewards: { referrer: [{ from: "2026-12-01", amount: 20 }], holdDays: 30, cashbackDays: 90 } }), "c");
const T0 = "2027-03-10T10:00:00.000Z";
const rec = (state: DisputeState, over: Partial<DisputeRecord> = {}): DisputeRecord => ({ dispute: "dp_1", stripeSession: S1, offering: "c", state, at: T0, amount: 30000, currency: "usd", source: "stripe", ...over });

describe("a dispute's state", () => {
  it("only a formal dispute pauses; inquiries and prevented ones don't", () => {
    for (const s of ["needs_response", "under_review", "appeal_needs_response", "something_new"]) assert.equal(disputeStateOf(s, false), "open", s);
    for (const s of ["warning_needs_response", "warning_under_review", "warning_closed", "prevented"]) assert.equal(disputeStateOf(s, false), null, s);
    assert.equal(disputeStateOf("lost", false), "lost");
    assert.equal(disputeStateOf("lost", true), "lost");
    assert.equal(disputeStateOf("won", true), "won");
    assert.equal(disputeStateOf("prevented", true), "won");
    assert.equal(disputeStateOf("warning_closed", true), null);
  });

  it("is the same whatever the order of its events; the later of two decisions counts", () => {
    const late = "2027-05-01T00:00:00.000Z";
    const holds = (...marks: DisputeRecord[]) => [marks, [...marks].reverse()].map((m) => disputeHolds(m).get(S1)?.state);
    assert.deepEqual(holds(rec("open"), rec("won", { at: late })), [undefined, undefined]);
    assert.deepEqual(holds(rec("open", { at: late }), rec("won")), [undefined, undefined]);
    assert.deepEqual(holds(rec("lost"), rec("won", { at: late })), [undefined, undefined]);
    assert.deepEqual(holds(rec("won"), rec("lost", { at: late })), ["lost", "lost"]);
    assert.deepEqual(holds(rec("won"), rec("lost")), ["lost", "lost"]);
    // Two disputes of one payment.
    assert.deepEqual(holds(rec("won"), rec("open", { dispute: "dp_2" })), ["open", "open"]);
    assert.deepEqual(holds(rec("lost"), rec("open", { dispute: "dp_2" })), ["lost", "lost"]);
  });

  it("round-trips through its file; a malformed one is refused, and its path can't leave the folder", () => {
    assert.equal(disputeRecordPath(rec("open")), `config/disputes/${S1}/dp_1-open.yaml`);
    for (const bad of [null, [], "x", {}, { ...rec("open"), state: "maybe" }, { ...rec("open"), at: "soon" }, { ...rec("open"), stripeSession: "../x" }, { ...rec("open"), dispute: "../x" }, { ...rec("open"), source: "me" }, { ...rec("open"), amount: -1 }])
      assert.throws(() => validateDisputeRecord(bad));
    assert.throws(() => disputeRecordPath(rec("open", { dispute: "dp_/../x" })));
    assert.match(serializeDisputeRecord(rec("lost")), /^# .*Delete this file/);
  });
});

describe("records of a disputed payment", () => {
  const cwd = process.cwd();
  let tmp: string;
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
    fs.writeFileSync(path.join(tmp, file), body);
  };
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "disputes-")));
    process.chdir(tmp);
  });
  after(() => {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  beforeEach(async () => {
    fs.rmSync(path.join(tmp, "acme"), { recursive: true, force: true });
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme\n        enrollments: true\n");
    put("acme/content/offerings/c/offering.yaml", "title: C\nformat: course\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n");
    put("acme/content/offerings/c/m/l.mdx", "Hi\n");
    put("acme/config/students.yaml", "students:\n  - email: guest@x.com\n    offerings: [c]\n");
    await writeEnrollmentRecord("acme", {
      email: "ann@x.com", userId: "user_ANN00000001", offering: "c", paidAt: "2027-03-01T10:00:00.000Z", amount: 30000, listAmount: 40000, currency: "usd",
      discounts: ["early", "credit-abcdefghijkl"], codes: ["EARLY"], referredBy: REFERRER, stripeSession: S1, source: "stripe",
    });
    await writeHouseholdEvent("acme", { stripeSession: S1, offering: "c", kind: "approve", email: "kid@x.com", relation: "child", at: "2027-03-02T10:00:00.000Z", by: "o@x.com" }, 1);
  });

  const report = () => enrollmentReport("c", loadAllEnrollmentRecords("acme"), { students: [] }, "2027-04-01", loadHouseholds("acme"));
  const roster = () => buildRoster({ records: loadAllEnrollmentRecords("acme"), files: [], credits: [], changes: [], households: loadHouseholds("acme"), effective: loadStudentsForCustomer("acme"), today: "2027-04-01" });
  const reward = () => referralRewards(loadAllEnrollmentRecords("acme"), new Map(), () => rules, Date.parse("2027-06-01T00:00:00Z"))[0]!;
  const access = () => [emailHasOfferingAccess("ann@x.com", "c"), emailHasOfferingAccess("kid@x.com", "c")];

  it("without a dispute nothing is marked", () => {
    assert.deepEqual(access(), [true, true]);
    assert.ok(!("dispute" in loadAllEnrollmentRecords("acme")[0]!));
    assert.equal(report().counts.disputed, 0);
    assert.equal(accessPausedByDispute("ann@x.com", "c"), false);
    assert.equal(reward().status, "due");
  });

  it("open: no access for the payer and the household, discount uses stay, the reward waits, the owner sees why", async () => {
    assert.equal(await writeDisputeRecord("acme", rec("open")), "created");
    assert.equal(await writeDisputeRecord("acme", rec("open")), "exists");
    assert.deepEqual(access(), [false, false]);
    assert.deepEqual(loadEnrollmentRecords("acme"), []);
    assert.equal(discountUses("acme").usesById.get("early"), 1);
    assert.ok(usedCreditIds("acme").has("credit-abcdefghijkl"));
    const r = report();
    assert.equal(r.paid[0]!.status, "disputed");
    assert.deepEqual(r.paid[0]!.dispute, { id: "dp_1", since: T0 });
    assert.deepEqual([r.counts.disputed, r.counts.active, r.counts.refunded, r.counts.participants], [1, 0, 0, 0]);
    assert.deepEqual([r.revenue, r.refunds], [{ usd: 30000 }, {}]);
    assert.match(paidRowsCsv(r.paid), /"disputed"/);
    assert.deepEqual(roster().map((x) => [x.email, x.status]), [["ann@x.com", "disputed"], ["kid@x.com", "disputed"]]);
    assert.equal(filterRoster(roster(), parseRosterFilters("status=disputed", "c")).length, 2);
    assert.equal(codeLinkRows([], loadAllEnrollmentRecords("acme"), "c").length, 1);
    assert.deepEqual([reward().status, reward().disputed], ["holding", true]);
    assert.deepEqual([referralReport(loadAllEnrollmentRecords("acme"))[0]!.paid, referralReport(loadAllEnrollmentRecords("acme"), Date.parse("2028-01-01"))[0]!.settled], [1, 0]);
    assert.deepEqual(cashbackCandidates(loadAllEnrollmentRecords("acme"), "user_ANN00000001", "usd", 90, Date.parse("2027-04-01")), []);
    for (const e of ["Ann@x.com", "kid@x.com"]) assert.equal(accessPausedByDispute(e, "c"), true);
    for (const e of ["stranger@x.com", undefined]) assert.equal(accessPausedByDispute(e, "c"), false);
  });

  it("won: everything is as before", async () => {
    await writeDisputeRecord("acme", rec("open"));
    await writeDisputeRecord("acme", rec("won", { at: "2027-05-10T10:00:00.000Z" }));
    assert.deepEqual(access(), [true, true]);
    assert.equal(report().paid[0]!.status, "active");
    assert.ok(!report().paid[0]!.dispute);
    assert.equal(reward().status, "due");
    assert.equal(accessPausedByDispute("ann@x.com", "c"), false);
  });

  it("lost: counts as a full refund everywhere, and says it was a dispute", async () => {
    await writeDisputeRecord("acme", rec("lost"));
    assert.deepEqual(access(), [false, false]);
    assert.equal(discountUses("acme").usesById.get("early"), undefined);
    const r = report();
    assert.deepEqual([r.paid[0]!.status, r.paid[0]!.refundedAt, r.paid[0]!.dispute?.id], ["refunded", T0, "dp_1"]);
    assert.deepEqual([r.revenue, r.refunds], [{}, { usd: 30000 }]);
    assert.deepEqual(roster().map((x) => x.status), ["refunded", "refunded"]);
    assert.equal(reward().status, "void");
    assert.equal(accessPausedByDispute("ann@x.com", "c"), false);
  });

  it("a reward already paid is owed back only after a loss", async () => {
    const payout = { referredSession: S1, offering: "c", referrer: REFERRER, amount: 2000, currency: "usd", method: "manual" as const, paidAt: "2027-05-01T00:00:00.000Z", source: "platform" as const };
    const row = () => referralRewards(loadAllEnrollmentRecords("acme"), new Map([[S1, payout]]), () => rules)[0]!;
    await writeDisputeRecord("acme", rec("open"));
    assert.deepEqual([row().status, row().refundedAfterPayout], ["paid", false]);
    await writeDisputeRecord("acme", rec("lost", { at: "2027-05-10T10:00:00.000Z" }));
    assert.deepEqual([row().status, row().refundedAfterPayout], ["paid", true]);
  });

  it("a refund file counts whatever the dispute says", async () => {
    await writeDisputeRecord("acme", rec("open"));
    await writeRefundRecord("acme", { stripeSession: S1, offering: "c", refundedAt: "2027-03-12T00:00:00.000Z", source: "stripe" });
    assert.equal(report().paid[0]!.status, "refunded");
    await writeDisputeRecord("acme", rec("won", { at: "2027-05-10T10:00:00.000Z" }));
    assert.deepEqual(access(), [false, false]);
  });

  it("a malformed or unknown file is skipped, like a refund's: access as without it, and nothing else breaks", () => {
    const errors: string[] = [];
    const real = console.error;
    console.error = (m: string) => void errors.push(m);
    try {
      put(`acme/config/disputes/${S1}/dp_1-open.yaml`, "state: [");
      put(`acme/config/disputes/${S1}/dp_2-open.yaml`, `${serializeDisputeRecord(rec("open", { dispute: "dp_2" }))}`.replace("state: open", "state: paused"));
      assert.deepEqual(access(), [true, true]);
    } finally {
      console.error = real;
    }
    assert.ok(errors.length >= 2 && errors.every((e) => e.startsWith("[disputes] skipped ")));
  });

  it("whether every dispute was won is read from the files as they are now", async () => {
    assert.equal(await disputesWon("acme", S1), false);
    await writeDisputeRecord("acme", rec("open"));
    assert.equal(await disputesWon("acme", S1), false);
    await writeDisputeRecord("acme", rec("won"));
    assert.equal(await disputesWon("acme", S1), true);
    await writeDisputeRecord("acme", rec("open", { dispute: "dp_2" }));
    assert.equal(await disputesWon("acme", S1), false);
    put(`acme/config/disputes/${S2}/dp_1-won.yaml`, "state: won\n");
    const real = console.error;
    console.error = () => undefined;
    assert.equal(await disputesWon("acme", S2), false);
    console.error = real;
  });
});

describe("the live state of a dispute", () => {
  const now = Date.parse(T0);
  const mark = (state: DisputeState, at = T0) => ({ dispute: "dp_1", stripeSession: S1, state, at });
  const stateOf = (stored: unknown) => zoomPayments({ zoomPayments: stored }, "c");

  it("a win replaces the pause and leaves nothing of it; the same or an older event changes nothing", () => {
    const open = disputePatch({}, "c", mark("open"), T0)!;
    assert.equal(disputePatch(open, "c", mark("open"), T0), null);
    const won = disputePatch(open, "c", mark("won"), T0)!;
    assert.equal(disputePatch(won, "c", mark("open"), T0), null);
    const grant = { session: S1, expires: now / 1000 + GRANT_TTL_SECONDS };
    assert.equal(grantRevoked(grant, stateOf(open), false), true);
    assert.equal(grantRevoked({ ...grant, session: S2 }, stateOf(open), false), false);
    assert.equal(grantRevoked(grant, stateOf(won), false), false);
  });

  it("a pause outranks the files for the deploy grace only; a win always counts", () => {
    const open = stateOf(disputePatch({}, "c", mark("open"), T0));
    assert.equal(liveDisputes(open, now + 60_000).length, 1);
    assert.equal(liveDisputes(open, now + 3 * 3600_000).length, 0);
    assert.equal(liveDisputes(stateOf(disputePatch({}, "c", mark("won"), T0)), now + 90 * 86_400_000).length, 1);
  });

  it("restoring an old backup never puts a pause back over a win", () => {
    const open = disputePatch({}, "c", mark("open"), T0);
    const won = disputePatch(open, "c", mark("won"), T0);
    assert.equal(stateOf(mergeStateField("zoomPayments", won, open)).disputes!.dp_1!.state, "won");
  });
});
