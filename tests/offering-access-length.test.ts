import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAccessLength } from "../lib/offering-access-length";

const MONTHS = { count: 4, unit: "month" };
const DATES = { startDate: "2027-01-10", endDate: "2027-03-10" };

describe("access: in offering.yaml", () => {
  it("reads the lengths and what the recordings count from", () => {
    assert.deepEqual(parseAccessLength({ from: " end ", recordings: "4 months", course: " 1 Year " }, DATES), { course: { count: 1, unit: "year" }, recordings: MONTHS, from: "end" });
    assert.deepEqual(parseAccessLength({ course: "90 days" }, {}), { course: { count: 90, unit: "day" } });
    assert.equal(parseAccessLength(undefined, {}), undefined);
    assert.equal(parseAccessLength({}, {}), undefined);
    assert.equal(parseAccessLength({ unknown: 1 }, {}), undefined);
  });

  it("refuses what it can't read, the first problem first", () => {
    const error = (raw: unknown, text: string) => assert.throws(() => parseAccessLength(raw, DATES), { message: `offering.yaml: ${text}` });
    for (const bad of [null, [], "3 months", 3]) error(bad, "access must be a mapping, e.g. access: { course: 3 months }");
    error({ course: null, recordings: null, from: null }, 'access.course must be a length like "3 months", "90 days" or "1 year"');
    error({ recordings: 4, from: null }, 'access.recordings must be a length like "4 months", "90 days" or "6 weeks"');
    for (const bad of [null, "", "Start", "constructor", ["start"]]) error({ from: bad }, "access.from must be start, end, joined or later-of-end-or-joined");
    error({ from: "joined" }, "access.from needs access.recordings (how long recordings stay open)");
  });

  it("recordings need the date they count from, unless it is the day a student joined", () => {
    const needsStart = { message: "offering.yaml: access.recordings counted from the course's start needs startDate as YYYY-MM-DD" };
    const needsEnd = { message: "offering.yaml: access.recordings counted from the course's end needs endDate as YYYY-MM-DD (or access.from: joined)" };
    const length = (from: string | undefined, course: Parameters<typeof parseAccessLength>[1]) => parseAccessLength({ recordings: "4 months", from }, course);

    assert.deepEqual(length("joined", {}), { recordings: MONTHS, from: "joined" });
    for (const from of [undefined, "end", "later-of-end-or-joined"]) {
      assert.ok(length(from, { endDate: "2027-03-10" }));
      for (const endDate of [undefined, "March", "2027-02-30"]) assert.throws(() => length(from, { startDate: "2027-01-10", endDate }), needsEnd);
    }

    assert.ok(length("start", { startDate: "2027-01-10" }));
    assert.throws(() => length("start", { endDate: "2027-03-10" }), needsStart);
    // A waitlist may open before the schedule is known, but a start date that is there must be a real one.
    assert.ok(length("start", { enrollment: { status: "waitlist" } }));
    assert.throws(() => length("start", { enrollment: { status: "open" } }), needsStart);
    assert.throws(() => length("start", { startDate: "2027-02-30", enrollment: { status: "waitlist" } }), needsStart);
  });
});
