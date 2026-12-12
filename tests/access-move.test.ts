import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { movedAccess, type StudentsConfig } from "../lib/students";

const cfg = (students: StudentsConfig["students"]): StudentsConfig => ({ students });

describe("move access to another email keeps the more generous access", () => {
  it("a target without access gets the old email's access as it is", () => {
    const c = cfg([{ email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" }, recordings: { c: [{ joined: "2027-01-10" }] } }]);
    assert.deepEqual(movedAccess(c, "old@mail.net", "new@mail.net", "c"), { until: "2027-06-30", recordings: [{ joined: "2027-01-10" }] });
  });

  it("a target with unlimited access stays unlimited", () => {
    const c = cfg([
      { email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" }, recordings: { c: [{ joined: "2027-01-10" }] } },
      { email: "new@mail.net", offerings: ["c"] },
    ]);
    const m = movedAccess(c, "old@mail.net", "new@mail.net", "c");
    assert.equal(m.until, null);
    assert.deepEqual(m.recordings, [{ joined: "2027-01-10" }, {}]);
  });

  it("the later end date wins, either way round", () => {
    const later = cfg([
      { email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" } },
      { email: "new@mail.net", offerings: ["c"], until: { c: "2027-09-30" } },
    ]);
    assert.equal(movedAccess(later, "old@mail.net", "new@mail.net", "c").until, "2027-09-30");
    assert.equal(movedAccess(later, "new@mail.net", "old@mail.net", "c").until, "2027-09-30");
  });

  it("an unlimited old email gives unlimited access over a dated target", () => {
    const c = cfg([
      { email: "old@mail.net", offerings: ["c"] },
      { email: "new@mail.net", offerings: ["c"], until: { c: "2027-09-30" } },
    ]);
    assert.equal(movedAccess(c, "old@mail.net", "new@mail.net", "c").until, null);
  });

  it("a target's expired access still counts for its recordings, and grants are not repeated", () => {
    const c = cfg([
      { email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" }, recordings: { c: [{ joined: "2027-01-10" }] } },
      { email: "new@mail.net", offerings: ["c"], until: { c: "2020-01-01" }, recordings: { c: [{ joined: "2027-01-10" }, { recordingsUntil: "2027-12-31" }] } },
    ]);
    const m = movedAccess(c, "old@mail.net", "new@mail.net", "c");
    assert.equal(m.until, "2027-06-30");
    assert.deepEqual(m.recordings, [{ joined: "2027-01-10" }, { recordingsUntil: "2027-12-31" }]);
  });

  it("access to another offering of the target doesn't count", () => {
    const c = cfg([
      { email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" } },
      { email: "new@mail.net", offerings: ["other"] },
    ]);
    assert.equal(movedAccess(c, "old@mail.net", "new@mail.net", "c").until, "2027-06-30");
  });
});
