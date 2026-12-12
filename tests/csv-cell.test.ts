import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defuseCsvFormula } from "../lib/csv-cell";
import { rosterCsv } from "../lib/roster-filter";

describe("CSV formula guard", () => {
  it("defuses formula starts, also after leading whitespace and in full-width", () => {
    for (const v of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", " =HYPERLINK(\"x\")", "  +1", "　=1", "＝1+1", " ＋1", "＠1", "－1"]) {
      assert.equal(defuseCsvFormula(v), `'${v}`, JSON.stringify(v));
    }
    for (const v of ["ann@mail.net", "Ann Lee", "", "2027-01-01", "48.00", " a=b", "x=1"]) assert.equal(defuseCsvFormula(v), v, JSON.stringify(v));
  });

  it("roster CSV uses it", () => {
    const csv = rosterCsv([{ email: "ann@mail.net", name: " =cmd", offering: "c", via: ["paid"], status: "active", refunds: 0, discounts: [], codes: [], members: [] } as never]);
    assert.match(csv, /"' =cmd"/);
  });
});
