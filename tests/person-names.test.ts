import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nameOf, personNames } from "../lib/person-names";
import { buildRoster, type RosterInput } from "../lib/roster";

describe("person names for admin pages", () => {
  it("takes the name of the latest payment that has one, else the past-students name", () => {
    const names = personNames(
      [
        { email: "Ann@Mail.net", name: "Ann Old", paidAt: "2027-01-01T00:00:00.000Z" },
        { email: "ann@mail.net", name: "Ann Lee", paidAt: "2027-03-01T00:00:00.000Z" },
        { email: "ann@mail.net", name: "  ", paidAt: "2027-04-01T00:00:00.000Z" },
        { email: "bob@mail.net", paidAt: "2027-02-01T00:00:00.000Z" },
      ],
      [{ email: "bob@mail.net", name: " Bob Ray " }, { email: "ann@mail.net", name: "Ann XL" }],
    );
    assert.equal(nameOf(names, "ANN@mail.net"), "Ann Lee");
    assert.equal(nameOf(names, "bob@mail.net"), "Bob Ray");
    assert.equal(nameOf(names, "nobody@mail.net"), undefined);
  });

  it("fills a roster row's name from another course's payment", () => {
    const input: RosterInput = {
      records: [{ email: "ann@mail.net", name: "Ann Lee", offering: "a", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: "cs_test_aaaaaaaaaaaa", source: "stripe" }],
      files: [{ email: "ann@mail.net", offerings: ["b"] }],
      credits: [],
      changes: [],
      households: new Map(),
      effective: { students: [{ email: "ann@mail.net", offerings: ["a", "b"] }] },
      today: "2027-04-01",
    };
    const rows = buildRoster(input);
    assert.deepEqual(rows.map((r) => [r.offering, r.name]), [["a", "Ann Lee"], ["b", "Ann Lee"]]);
  });
});
