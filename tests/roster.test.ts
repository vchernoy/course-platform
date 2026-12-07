import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AccessChange } from "../lib/access-changes";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { foldHousehold, householdHostKey, type HouseholdEvent } from "../lib/household";
import { buildRoster, rosterVisibleTo, type RosterInput } from "../lib/roster";
import { validateAdminsContent } from "../lib/admins";
import { filterRoster, parseRosterFilters, rosterCsv, rosterFiltersQuery } from "../lib/roster-filter";
import { mergeStudentsConfigs } from "../lib/students";

const S1 = "cs_test_aaaaaaaaaaaa";
const S2 = "cs_test_bbbbbbbbbbbb";
const pay = (over: Partial<EnrollmentRecord & { refund?: RefundRecord }> = {}): EnrollmentRecord & { refund?: RefundRecord } => ({
  email: "Ann@mail.net",
  name: "Ann Lee",
  offering: "c",
  paidAt: "2027-03-01T10:00:00.000Z",
  stripeSession: S1,
  source: "stripe",
  amount: 48000,
  currency: "usd",
  until: "2027-07-01",
  ...over,
});
const hev = (over: Partial<HouseholdEvent>): HouseholdEvent => ({ stripeSession: S1, offering: "c", kind: "approve", email: "bob@mail.net", relation: "spouse", at: "2027-03-02T10:00:00.000Z", by: "o@x.com", ...over });
const change = (over: Partial<AccessChange>): AccessChange => ({ id: "access-aaaaaaaaaaaa", offering: "c", email: "cat@mail.net", action: "grant", at: "2027-03-03T10:00:00.000Z", by: "Owner@x.com", source: "platform", reason: "added", ...over });

function input(over: Partial<RosterInput> = {}): RosterInput {
  return { records: [], files: [], credits: [], changes: [], households: new Map(), effective: { students: [] }, today: "2027-04-01", ...over };
}

describe("Students roster (lib/roster.ts)", () => {
  it("one row per person and course, with every way in, payment, discounts and household both ways", () => {
    const hostKey = householdHostKey("c", "cat@mail.net");
    const rows = buildRoster(
      input({
        records: [pay({ codes: ["FRIENDS"], discounts: ["friends"] }), pay({ paidAt: "2027-03-10T00:00:00.000Z", stripeSession: S2, amount: 40000 })],
        files: [{ email: "ann@mail.net", offerings: ["c", "old"] }],
        credits: [{ creditId: "credit-aaaaaaaaaaaa", email: "dan@mail.net", offering: "c", enrolledAt: "2027-03-04T00:00:00.000Z", discounts: ["returning"], source: "credit" }],
        changes: [change({})],
        households: foldHousehold([hev({}), hev({ stripeSession: hostKey, host: "cat@mail.net", email: "kid@mail.net", relation: "child", at: "2027-03-05T00:00:00.000Z" })]),
        effective: mergeStudentsConfigs([
          { students: [{ email: "ann@mail.net", offerings: ["c"], until: { c: "2027-07-01" } }, { email: "bob@mail.net", offerings: ["c"], until: { c: "2027-07-01" } }] },
          { students: [{ email: "cat@mail.net", offerings: ["c"] }, { email: "dan@mail.net", offerings: ["c"] }, { email: "kid@mail.net", offerings: ["c"] }] },
        ]),
      })
    );
    const by = (e: string, o = "c") => rows.find((r) => r.email === e && r.offering === o)!;
    assert.deepEqual(rows.map((r) => `${r.offering}:${r.email}`), ["c:ann@mail.net", "c:bob@mail.net", "c:cat@mail.net", "c:dan@mail.net", "c:kid@mail.net", "old:ann@mail.net"]);

    const ann = by("ann@mail.net");
    assert.deepEqual(ann.via, ["paid", "file"]);
    assert.equal(ann.name, "Ann Lee");
    assert.equal(ann.status, "active");
    assert.equal(ann.until, "2027-07-01");
    assert.deepEqual(ann.paid, { amount: 40000, currency: "usd", times: 2 }); // latest amount, paid twice
    assert.deepEqual([ann.discounts, ann.codes], [["friends"], ["FRIENDS"]]);
    assert.deepEqual(ann.members, [{ email: "bob@mail.net", relation: "spouse" }]);
    assert.equal(ann.addedAt, "2027-03-01");

    const bob = by("bob@mail.net");
    assert.deepEqual([bob.via, bob.householdOf, bob.relation, bob.status], [["household"], "ann@mail.net", "spouse", "active"]);

    const cat = by("cat@mail.net");
    assert.deepEqual([cat.via, cat.addedBy, cat.until, cat.members], [["manual"], "owner@x.com", undefined, [{ email: "kid@mail.net", relation: "child" }]]);
    assert.deepEqual([by("kid@mail.net").householdOf, by("kid@mail.net").status], ["cat@mail.net", "active"]);
    assert.deepEqual([by("dan@mail.net").via, by("dan@mail.net").discounts], [["credit"], ["returning"]]);
    // A students.yaml row for a past course with no access now.
    assert.deepEqual([by("ann@mail.net", "old").via, by("ann@mail.net", "old").status], [["file"], "expired"]);
  });

  it("status: closed by an owner, refunded, expired", () => {
    const refunded = { stripeSession: S1, offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" as const };
    const rows = buildRoster(
      input({
        records: [pay({ refund: refunded }), pay({ email: "fay@mail.net", stripeSession: S2, until: "2027-03-31" })],
        households: foldHousehold([hev({})]),
        changes: [change({}), change({ id: "access-bbbbbbbbbbbb", action: "end", at: "2027-03-20T00:00:00.000Z", reason: "closed" }), change({ id: "access-cccccccccccc", email: "zed@mail.net", action: "end" })],
        effective: { students: [{ email: "fay@mail.net", offerings: ["c"], until: { c: "2027-03-31" } }] },
      })
    );
    const st = Object.fromEntries(rows.map((r) => [r.email, r.status]));
    assert.deepEqual(st, { "ann@mail.net": "refunded", "bob@mail.net": "refunded", "cat@mail.net": "closed", "fay@mail.net": "expired" });
    assert.equal(rows.find((r) => r.email === "ann@mail.net")!.refunds, 1);
    assert.equal(rows.find((r) => r.email === "ann@mail.net")!.paid, undefined);
    assert.equal(rows.find((r) => r.email === "fay@mail.net")!.until, "2027-03-31");
    // An "end" with no way in lists nobody.
    assert.ok(!rows.some((r) => r.email === "zed@mail.net"));
  });
});

describe("Students filters (lib/roster-filter.ts)", () => {
  const rows = buildRoster(
    input({
      records: [pay({ codes: ["FRIENDS"] }), pay({ email: "eve@mail.net", stripeSession: S2, refund: { stripeSession: S2, offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" } })],
      changes: [change({}), change({ id: "access-dddddddddddd", email: "old@mail.net", offering: "old" })],
      households: foldHousehold([hev({})]),
      effective: { students: [{ email: "ann@mail.net", offerings: ["c"] }, { email: "bob@mail.net", offerings: ["c"] }, { email: "cat@mail.net", offerings: ["c"] }, { email: "old@mail.net", offerings: ["old"] }] },
    })
  );
  const pick = (search: string) => filterRoster(rows, parseRosterFilters(search, "c")).map((r) => r.email);

  it("defaults to this course's active students; groups AND, chips OR", () => {
    assert.deepEqual(pick(""), ["ann@mail.net", "bob@mail.net", "cat@mail.net"]);
    assert.deepEqual(pick("?via=paid,manual"), ["ann@mail.net", "cat@mail.net"]);
    assert.deepEqual(pick("?via=paid,manual&has=discount"), ["ann@mail.net"]);
    assert.deepEqual(pick("?status=refunded"), ["eve@mail.net"]);
    assert.deepEqual(pick("?status="), ["ann@mail.net", "bob@mail.net", "cat@mail.net", "eve@mail.net"]); // no status chip: all
    assert.deepEqual(pick("?course=all"), ["ann@mail.net", "bob@mail.net", "cat@mail.net", "old@mail.net"]);
    assert.deepEqual(pick("?course=old"), ["old@mail.net"]);
    assert.deepEqual(pick("?has=member"), ["bob@mail.net"]);
    assert.deepEqual(pick("?has=household"), ["ann@mail.net"]);
    assert.deepEqual(pick("?q=ANN"), ["ann@mail.net", "bob@mail.net"]); // name, email, or household of
    assert.deepEqual(pick("?via=bogus&status=bogus"), pick("?status=")); // unknown chips are ignored
  });

  it("query round-trip leaves defaults out", () => {
    assert.equal(rosterFiltersQuery(parseRosterFilters("", "c"), "c"), "");
    const f = parseRosterFilters("?course=all&via=paid&status=active,expired&has=twice&q=x", "c");
    assert.equal(rosterFiltersQuery(f, "c"), "?course=all&via=paid&status=active%2Cexpired&has=twice&q=x");
    assert.deepEqual(parseRosterFilters(rosterFiltersQuery(f, "c"), "c"), f);
  });

  it("CSV: one line per row shown, quoted, formulas defused", () => {
    const csv = rosterCsv(filterRoster(rows, parseRosterFilters("?via=paid", "c")));
    const lines = csv.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /^email,name,course,how,status/);
    assert.match(lines[1]!, /^"ann@mail.net","Ann Lee","c","paid","active","","480.00","usd","1","0","","FRIENDS","","","bob@mail.net","2027-03-01",""$/);
    const evil = rosterCsv([{ ...rows[0]!, name: "=HYPERLINK(1)" }]);
    assert.match(evil, /"'=HYPERLINK\(1\)"/);
  });
});

describe("Students roster: who sees which rows", () => {
  const rows = buildRoster(input({ files: [{ email: "a@mail.net", offerings: ["c", "d", "old"] }] }));
  const config = validateAdminsContent({
    admins: [
      { email: "all@x.com", assignments: [{ role: "owner", scope: { type: "platform" } }] },
      { email: "c-owner@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "c" } }, { role: "editor", scope: { type: "offering", slug: "d" } }] },
      { email: "editor@x.com", assignments: [{ role: "editor", scope: { type: "platform" } }] },
    ],
  });
  const seen = (email?: string) => rosterVisibleTo(rows, config, email).map((r) => r.offering);

  it("an owner of the whole customer sees every course, past ones too; an owner of one course only theirs", () => {
    assert.deepEqual(seen("ALL@x.com"), ["c", "d", "old"]);
    assert.deepEqual(seen("c-owner@x.com"), ["c"]); // editor of d: no student data
    assert.deepEqual(seen("editor@x.com"), []);
    assert.deepEqual(seen(undefined), []);
  });
});
