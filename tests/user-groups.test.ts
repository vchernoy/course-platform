import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EnrollmentRecord } from "../lib/enrollment-records";
import { accessLock, sitePageView } from "../lib/site-access";
import { parseSiteAccess, validateSiteContent } from "../lib/sites";
import { validateStudentsContent } from "../lib/students";
import { isCustomerOwnerFromConfig, validateAdminsContent } from "../lib/admins";
import { groupMembers, groupsOf, validateGroupsContent } from "../lib/user-groups";
import { accessMoves, latestAccessChanges, paymentHolder, type AccessChange } from "../lib/access-changes";

const groups = validateGroupsContent({
  alumni: { title: "Investing alumni", paidFor: ["basics-2026", "constructor"] },
  friends: { emails: ["Guest@Mail.net", { email: "old@mail.net", until: "2026-01-01" }] },
  past: { emails: ["x@mail.net"], until: "2026-01-01" },
});
const rec = (email: string, offering: string, until?: string): EnrollmentRecord => ({
  email, offering, paidAt: "2026-05-01T00:00:00Z", stripeSession: "cs_test_aaaaaaaaaaaa", source: "stripe", ...(until ? { until } : {}),
});
const manual = validateStudentsContent({
  students: [
    { email: "guest-seat@mail.net", offerings: ["basics-2026"] },
    { email: "alum@mail.net", offerings: ["basics-2026"], alumni: true },
  ],
}).students;
const today = "2027-06-01";

describe("user groups (#47)", () => {
  it("validates groups.yaml", () => {
    assert.equal(groups.alumni!.title, "Investing alumni");
    assert.equal(groups.friends!.title, "friends");
    assert.throws(() => validateGroupsContent({ "Bad Id": {} }), /invalid group id/);
    assert.throws(() => validateGroupsContent({ g: { paidFor: "basics" } }), /paidFor must be a list/);
    assert.throws(() => validateGroupsContent({ g: { emails: ["not-an-email"] } }), /must be an email/);
    assert.throws(() => validateGroupsContent({ g: { members: [] } }), /not a group field/);
    assert.throws(() => validateStudentsContent({ students: [{ email: "a@b.co", offerings: ["x"], alumni: "yes" }] }), /alumni must be true or false/);
  });

  it("paid is for life (an ended course access still counts); manual rows only with alumni: true", () => {
    const records = [rec("buyer@mail.net", "basics-2026", "2026-08-01"), rec("other@mail.net", "unrelated")];
    assert.deepEqual([...groupsOf("Buyer@mail.net", groups, records, manual, today)], ["alumni"]);
    assert.deepEqual([...groupsOf("other@mail.net", groups, records, manual, today)], []);
    assert.deepEqual([...groupsOf("guest-seat@mail.net", groups, records, manual, today)], []);
    assert.deepEqual([...groupsOf("alum@mail.net", groups, records, manual, today)], ["alumni"]);
    // A refunded record isn't passed in (loadEnrollmentRecords drops it): no membership.
    assert.deepEqual([...groupsOf("buyer@mail.net", groups, [], manual, today)], []);
    // A prototype-named offering is just a slug.
    assert.deepEqual([...groupsOf("c@mail.net", groups, [rec("c@mail.net", "constructor")], [], today)], ["alumni"]);
  });

  it("household members of a payment count for paidFor like the payer; not for another course; gone with the payment", () => {
    const r = rec("buyer@mail.net", "basics-2026", "2026-08-01");
    const households = new Map([
      [
        r.stripeSession,
        {
          stripeSession: r.stripeSession,
          offering: "basics-2026",
          members: [{ email: "Spouse@mail.net", relation: "spouse" as const, approvedAt: "2026-05-01T00:00:00Z", approvedBy: "o@x.com" }],
          pending: [],
          declined: [],
        },
      ],
    ]);
    assert.deepEqual([...groupsOf("spouse@mail.net", groups, [r], manual, today, households)], ["alumni"]);
    assert.deepEqual([...groupsOf("spouse@mail.net", groups, [r], manual, today)], []);
    // A refunded payment isn't passed in: its household drops out too.
    assert.deepEqual([...groupsOf("spouse@mail.net", groups, [], manual, today, households)], []);
    // A household recorded for another course than the payment grants nothing.
    const wrong = new Map([[r.stripeSession, { ...households.get(r.stripeSession)!, offering: "unrelated" }]]);
    assert.deepEqual([...groupsOf("spouse@mail.net", groups, [r], manual, today, wrong)], []);
  });

  it("Close access on a payer: out of paidFor groups with their household; a move keeps both", () => {
    const r = rec("buyer@mail.net", "basics-2026");
    const households = new Map([
      [r.stripeSession, { stripeSession: r.stripeSession, offering: "basics-2026", members: [{ email: "spouse@mail.net", relation: "spouse" as const, approvedAt: "2026-05-02T00:00:00Z", approvedBy: "o@x.com" }], pending: [], declined: [] }],
    ]);
    const change = (reason: AccessChange["reason"], at = "2026-06-01T00:00:00Z", action: AccessChange["action"] = "end"): Map<string, AccessChange> =>
      latestAccessChanges([{ id: "access-aaaaaaaaaaaa", offering: "basics-2026", email: "Buyer@mail.net", action, at, by: "o@x.com", source: "platform", reason }]);
    const of = (email: string, latest: Map<string, AccessChange>) => [...groupsOf(email, groups, [r], manual, today, households, latest)];
    assert.deepEqual(of("buyer@mail.net", new Map()), ["alumni"]);
    assert.deepEqual(of("buyer@mail.net", change("closed")), []);
    assert.deepEqual(of("spouse@mail.net", change("closed")), []);
    assert.deepEqual(of("buyer@mail.net", change("moved-from")), ["alumni"]);
    assert.deepEqual(of("spouse@mail.net", change("moved-from")), ["alumni"]);
    // A change before the payment, or a grant, doesn't take anyone out.
    assert.deepEqual(of("buyer@mail.net", change("closed", "2026-04-01T00:00:00Z")), ["alumni"]);
    assert.deepEqual(of("spouse@mail.net", change("extended", "2026-06-01T00:00:00Z", "grant")), ["alumni"]);
  });

  it("a move takes the payment's paidFor membership to the new email; closing that email ends it and the household's", () => {
    const r = rec("buyer@mail.net", "basics-2026");
    const households = new Map([
      [r.stripeSession, { stripeSession: r.stripeSession, offering: "basics-2026", members: [{ email: "spouse@mail.net", relation: "spouse" as const, approvedAt: "2026-05-02T00:00:00Z", approvedBy: "o@x.com" }], pending: [], declined: [] }],
    ]);
    const at = "2026-06-01T00:00:00Z";
    const base = { offering: "basics-2026", by: "o@x.com", source: "platform" as const };
    const move: AccessChange[] = [
      { ...base, id: "access-aaaaaaaaaaaa", email: "new@mail.net", action: "grant", at, reason: "moved-to" },
      { ...base, id: "access-bbbbbbbbbbbb", email: "buyer@mail.net", action: "end", at, reason: "moved-from" },
    ];
    const of = (email: string, changes: AccessChange[]) => [...groupsOf(email, groups, [r], manual, today, households, latestAccessChanges(changes), accessMoves(changes))];
    assert.deepEqual(of("new@mail.net", move), ["alumni"]);
    assert.deepEqual(of("buyer@mail.net", move), []);
    assert.deepEqual(of("spouse@mail.net", move), ["alumni"]);
    const closed: AccessChange[] = [...move, { ...base, id: "access-cccccccccccc", email: "new@mail.net", action: "end", at: "2026-07-01T00:00:00Z", reason: "closed" }];
    assert.deepEqual(of("new@mail.net", closed), []);
    assert.deepEqual(of("buyer@mail.net", closed), []);
    assert.deepEqual(of("spouse@mail.net", closed), []);
    // A move followed again: the latest email holds it.
    const twice: AccessChange[] = [
      ...move,
      { ...base, id: "access-dddddddddddd", email: "third@mail.net", action: "grant", at: "2026-07-01T00:00:00Z", reason: "moved-to" },
      { ...base, id: "access-eeeeeeeeeeee", email: "new@mail.net", action: "end", at: "2026-07-01T00:00:00Z", reason: "moved-from" },
    ];
    assert.deepEqual(of("third@mail.net", twice), ["alumni"]);
    assert.deepEqual(of("new@mail.net", twice), []);
    // A later grant to the old email doesn't take the payment back from the new one.
    const regrant: AccessChange[] = [...closed, { ...base, id: "access-ffffffffffff", email: "buyer@mail.net", action: "grant", at: "2026-08-01T00:00:00Z", reason: "added" }];
    assert.deepEqual(of("buyer@mail.net", regrant), []);
    assert.deepEqual(of("spouse@mail.net", regrant), []);
    // A move before the payment doesn't move it.
    const early: AccessChange[] = move.map((c) => ({ ...c, at: "2026-01-01T00:00:00Z" }));
    assert.deepEqual(of("buyer@mail.net", early), ["alumni"]);
  });

  it("a long chain of moves is followed to its end, including a closure there", () => {
    const base = { offering: "basics-2026", by: "o@x.com", source: "platform" as const };
    const at = (i: number) => new Date(Date.UTC(2026, 5, 1) + i * 3600_000).toISOString();
    const chain: AccessChange[] = [];
    for (let i = 0; i < 30; i++) {
      const id = (n: number) => `access-${String(n).padStart(12, "0")}`;
      chain.push({ ...base, id: id(2 * i), email: `m${i + 1}@mail.net`, action: "grant", at: at(i), reason: "moved-to" });
      chain.push({ ...base, id: id(2 * i + 1), email: i === 0 ? "buyer@mail.net" : `m${i}@mail.net`, action: "end", at: at(i), reason: "moved-from" });
    }
    const r = rec("buyer@mail.net", "basics-2026");
    assert.equal(paymentHolder(r, latestAccessChanges(chain), accessMoves(chain)), "m30@mail.net");
    const closed = [...chain, { ...base, id: "access-zzzzzzzzzzzz", email: "m30@mail.net", action: "end" as const, at: at(40), reason: "closed" as const }];
    assert.equal(paymentHolder(r, latestAccessChanges(closed), accessMoves(closed)), undefined);
  });

  it("accessMoves pairs a move's two changes; an ambiguous pair is left out", () => {
    const base = { offering: "c", by: "o@x.com", source: "platform" as const, at: "2026-06-01T00:00:00Z" };
    const pair: AccessChange[] = [
      { ...base, id: "access-aaaaaaaaaaaa", email: "New@mail.net", action: "grant", reason: "moved-to" },
      { ...base, id: "access-bbbbbbbbbbbb", email: "old@mail.net", action: "end", reason: "moved-from" },
    ];
    assert.deepEqual([...accessMoves(pair)], [["old@mail.net\nc", [{ at: base.at, to: "new@mail.net" }]]]);
    assert.deepEqual([...accessMoves([...pair, { ...base, id: "access-cccccccccccc", email: "other@mail.net", action: "grant", reason: "moved-to" }])], []);
    assert.deepEqual([...accessMoves([pair[1]!])], []);
    assert.deepEqual([...accessMoves([pair[0]!, { ...pair[1]!, by: "someone@x.com" }])], []);
  });

  it("listed emails, with per-email and per-group end dates", () => {
    assert.deepEqual([...groupsOf("guest@mail.net", groups, [], [], today)], ["friends"]);
    assert.deepEqual([...groupsOf("old@mail.net", groups, [], [], today)], []);
    assert.deepEqual([...groupsOf("x@mail.net", groups, [], [], today)], []);
    assert.deepEqual(groupMembers(groups.friends!, [], [], today), [{ email: "guest@mail.net", via: "email" }]);
  });

  it("access on sites and pages", () => {
    assert.deepEqual(parseSiteAccess("members", "a"), { kind: "members" });
    assert.deepEqual(parseSiteAccess(["group:a", "group:b", "group:a"], "a"), { kind: "groups", groups: ["a", "b"] });
    assert.throws(() => parseSiteAccess(["members", "group:a"], "a"), /must be public, members/);
    assert.throws(() => parseSiteAccess("group:Bad", "a"), /must be public/);
    const site = validateSiteContent({
      title: "Articles",
      visibility: "public",
      navigation: [{ title: "Home", page: "index" }],
      access: "members",
      pages: { dictionary: { access: "group:alumni" }, about: { access: "public" } },
    });
    const now = Date.now();
    const anon = { isTeam: false };
    const member = { isTeam: false, email: "a@mail.net", groups: new Set(["alumni"]) };
    const signedIn = { isTeam: false, email: "b@mail.net" };
    assert.equal(sitePageView(site, "about", anon, now)!.locked, undefined);
    assert.equal(sitePageView(site, "about", anon, now)!.indexable, true);
    assert.equal(sitePageView(site, "index", anon, now)!.locked, "sign-in");
    assert.equal(sitePageView(site, "index", signedIn, now)!.locked, undefined);
    assert.equal(sitePageView(site, "index", signedIn, now)!.indexable, false);
    assert.equal(sitePageView(site, "dictionary", signedIn, now)!.locked, "not-member");
    assert.equal(sitePageView(site, "dictionary", member, now)!.locked, undefined);
    assert.equal(sitePageView(site, "dictionary", { isTeam: true }, now)!.locked, undefined);
    assert.equal(accessLock({ kind: "groups", groups: ["x"] }, anon), "sign-in");
  });

  it("the groups report is for platform-wide owners of the customer only", () => {
    const admins = validateAdminsContent({
      admins: [
        { email: "boss@mail.net", assignments: [{ role: "owner", scope: { type: "platform" } }] },
        { email: "one@mail.net", assignments: [{ role: "owner", scope: { type: "offering", slug: "basics" } }] },
        { email: "ed@mail.net", assignments: [{ role: "editor", scope: { type: "platform" } }] },
      ],
    });
    assert.equal(isCustomerOwnerFromConfig(admins, "Boss@mail.net"), true);
    assert.equal(isCustomerOwnerFromConfig(admins, "one@mail.net"), false);
    assert.equal(isCustomerOwnerFromConfig(admins, "ed@mail.net"), false);
    assert.equal(isCustomerOwnerFromConfig(admins, undefined), false);
  });
});
