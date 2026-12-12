import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AccessChange } from "../lib/access-changes";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { foldHousehold, householdHostKey, type HouseholdEvent } from "../lib/household";
import { buildRoster, rosterVisibleTo, type RosterInput } from "../lib/roster";
import { validateAdminsContent } from "../lib/admins";
import { validatePastStudents } from "../lib/past-students";
import { PAST_COURSE } from "../lib/roster-filter";
import { filterRoster, mailingCsv, parseRosterFilters, rosterCsv, rosterFiltersQuery } from "../lib/roster-filter";
import { adminReturnUrl } from "../lib/admin-return";
import { studentsResultText } from "../lib/admin-messages";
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
    assert.deepEqual(ann.sessions, [S2, S1], "payments to refund in Stripe, latest first");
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
    assert.match(lines[1]!, /^"ann@mail.net","Ann Lee","c","paid","active","","480.00","usd","1","0","","FRIENDS","","","bob@mail.net","2027-03-01","","",""$/);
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

describe("Past students from the previous platform (lib/past-students.ts)", () => {
  const { students, skipped } = validatePastStudents([
    { email: " Olga@Mail.net ", name: "Olga V", purchases: [{ product: "Course, Sep", date: new Date("2024-09-20T00:00:00Z"), amount: 420, currency: "USD" }, { product: "Webinar", date: "2023-07-07", amount: 30 }], unsubscribed: false },
    { email: "gone@mail.net", purchases: [{ product: "Course", date: "2022-03-23", amount: 370 }, { product: "", date: "2022-01-01" }, { product: "x", date: "soon" }], unsubscribed: true },
    { email: "not an email" },
    "junk",
  ]);

  it("validates: normal emails, dates sorted, bad entries and purchases skipped", () => {
    assert.equal(skipped, 2);
    assert.deepEqual(students[0], { email: "olga@mail.net", name: "Olga V", purchases: [{ product: "Webinar", date: "2023-07-07", amount: 30 }, { product: "Course, Sep", date: "2024-09-20", amount: 420, currency: "usd" }] });
    assert.deepEqual(students[1], { email: "gone@mail.net", purchases: [{ product: "Course", date: "2022-03-23", amount: 370 }], unsubscribed: true });
    assert.deepEqual(validatePastStudents(null), { students: [], skipped: 0 });
  });

  it("one row each in the Past course: status Past, total paid, purchases; hidden by default; 'not in any new course'", () => {
    const rows = buildRoster(input({ past: students, records: [pay({ email: "olga@mail.net" })], effective: { students: [{ email: "olga@mail.net", offerings: ["c"] }] } }));
    const past = rows.filter((r) => r.offering === PAST_COURSE);
    assert.deepEqual(past.map((r) => [r.email, r.via, r.status, r.paid, r.addedAt, r.purchases?.length, r.unsubscribed]), [
      ["gone@mail.net", ["xl"], "past", { amount: 37000, currency: "usd", times: 1 }, "2022-03-23", 1, true],
      ["olga@mail.net", ["xl"], "past", { amount: 45000, currency: "usd", times: 2 }, "2023-07-07", 2, undefined],
    ]);
    const pick = (search: string) => filterRoster(rows, parseRosterFilters(search, "c")).map((r) => `${r.offering}:${r.email}`);
    assert.deepEqual(pick(""), ["c:olga@mail.net"]);
    assert.deepEqual(pick(`?course=${PAST_COURSE}&status=past`), [`${PAST_COURSE}:gone@mail.net`, `${PAST_COURSE}:olga@mail.net`]);
    assert.deepEqual(pick(`?course=${PAST_COURSE}&status=past&has=notnew`), [`${PAST_COURSE}:gone@mail.net`]); // Olga is in course c already
    assert.deepEqual(pick(`?course=${PAST_COURSE}&status=past&has=twice`), []); // several old purchases aren't a repeat payment
    assert.deepEqual(pick("?via=xl&course=all&status=past&q=olga"), [`${PAST_COURSE}:olga@mail.net`]);
    const csv = rosterCsv(past).trim().split("\n");
    assert.match(csv[0]!, /,past_purchases,unsubscribed$/);
    assert.match(csv[1]!, /"2022-03-23 Course 370 usd","yes"$/);
  });

  it("only owners of the whole customer see past students", () => {
    const rows = buildRoster(input({ past: students }));
    const config = validateAdminsContent({
      admins: [
        { email: "all@x.com", assignments: [{ role: "owner", scope: { type: "platform" } }] },
        { email: "c-owner@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "c" } }] },
      ],
    });
    assert.equal(rosterVisibleTo(rows, config, "all@x.com").length, 2);
    assert.equal(rosterVisibleTo(rows, config, "c-owner@x.com").length, 0);
    // An owner of every offering (legacy wildcard) is still not an owner of the whole customer.
    const legacy = validateAdminsContent({ admins: [{ email: "star@x.com", role: "owner", offerings: ["*"] }] });
    assert.equal(rosterVisibleTo(rows, legacy, "star@x.com").length, 0);
  });

  it("no total across currencies", () => {
    const mixed = validatePastStudents([{ email: "m@mail.net", purchases: [{ product: "A", date: "2024-01-01", amount: 100, currency: "usd" }, { product: "B", date: "2024-02-01", amount: 100, currency: "eur" }] }, { email: "n@mail.net", purchases: [{ product: "A", date: "2024-01-01", amount: 100 }, { product: "B", date: "2024-02-01", amount: 50, currency: "usd" }] }]).students;
    const rows = buildRoster(input({ past: mixed }));
    assert.deepEqual(rows.map((r) => r.paid), [{ times: 2 }, { amount: 15000, currency: "usd", times: 2 }]);
    assert.match(rosterCsv(rows), /"2024-01-01 A 100 usd; 2024-02-01 B 100 eur"/);
    const unpriced = validatePastStudents([{ email: "u@mail.net", purchases: [{ product: "A", date: "2024-01-01", amount: 100 }, { product: "Gift", date: "2024-02-01" }] }]).students;
    assert.deepEqual(buildRoster(input({ past: unpriced }))[0]!.paid, { times: 2 });
  });
});

describe("Students table actions: where forms go back to, results, mailing CSV", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  it("forms from the table come back to it with the same filters; others to Enrollments", () => {
    assert.equal(adminReturnUrl(form({}), "c", { access: "done-grant", welcome: undefined }, "access"), "/admin/offerings/c/enrollments?access=done-grant#access");
    assert.equal(
      adminReturnUrl(form({ return: "students", view: "?via=paid%2Ccredit&q=ann" }), "c", { access: "done-grant", welcome: "sent" }, "access"),
      "/admin/offerings/c/students?via=paid%2Ccredit&q=ann&access=done-grant&welcome=sent#result"
    );
    // Only the table's own keys: no other parameter, path or host from the form.
    assert.equal(
      adminReturnUrl(form({ return: "students", view: "next=https://evil.example&access=forged&course=all#x" }), "c", { household: "problem:No seats left." }, "household"),
      "/admin/offerings/c/students?course=all%23x&household=problem%3ANo+seats+left.#result"
    );
    assert.equal(adminReturnUrl(form({ return: "elsewhere", view: "q=x" }), "c", { credit: "given" }, "credits"), "/admin/offerings/c/enrollments?credit=given#credits");
  });

  it("result messages", () => {
    assert.match(studentsResultText({ access: "done-grant", welcome: "sent" })!, /^Access given\..* Welcome email sent\.$/);
    assert.equal(studentsResultText({ access: "welcome-sent" }), "Welcome email sent again.");
    assert.equal(studentsResultText({ household: "problem:host-lost-access" }), "That student has no access to this course now.");
    assert.equal(studentsResultText({ household: "problem:That student has no access to this course now." }), "Something went wrong; nothing was changed.");
    assert.match(studentsResultText({ discount: "created" })!, /^Saved\./);
    assert.equal(studentsResultText({ access: "made-up" }), null);
    assert.equal(studentsResultText({}), null);
  });

  it("mailing CSV: one line per email, first names, the unsubscribed left out", () => {
    const base = { via: ["paid" as const], status: "active" as const, refunds: 0, discounts: [], codes: [], members: [] };
    const { csv, count, skipped } = mailingCsv([
      { ...base, email: "ann@mail.net", offering: "c" },
      { ...base, email: "ann@mail.net", offering: "past-xl", name: "Ann Lee" },
      { ...base, email: "=cmd@mail.net", offering: "c", name: "Eve" },
      { ...base, email: "gus@mail.net", offering: "past-xl", name: "Gus", unsubscribed: true },
      { ...base, email: "gus@mail.net", offering: "c" },
    ]);
    assert.equal(csv, 'email,first_name\n"ann@mail.net","Ann"\n"\'=cmd@mail.net","Eve"\n');
    assert.deepEqual([count, skipped], [2, 1]);
    // Unsubscribed on a row that isn't selected (their past-XL row): still left out.
    const other = mailingCsv([{ ...base, email: "gus@mail.net", offering: "c" }], new Set(["gus@mail.net"]));
    assert.deepEqual([other.count, other.skipped, other.csv], [0, 1, "email,first_name\n"]);
  });
});
