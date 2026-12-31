import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accessChangeRows, accessChangeText, changeAfterPayment } from "../lib/access-change-rows";
import { latestAccessChanges, type AccessChange } from "../lib/access-changes";
import type { StudentsConfig } from "../lib/students";

const change = (id: string, over: Partial<AccessChange> = {}): AccessChange => ({
  id: `access-${id}`,
  offering: "course-a",
  email: "pat@example.com",
  action: "grant",
  at: "2027-03-01T10:00:00.000Z",
  by: "owner@example.com",
  source: "platform",
  ...over,
});

describe("owners' access changes on the Enrollments page", () => {
  it("lists this course's changes, newest first, with the access now only on each person's latest one", () => {
    const changes = [
      change("old"),
      change("elsewhere", { offering: "course-b" }),
      change("kim", { email: "kim@example.com", action: "end", at: "2027-03-02T10:00:00.000Z" }),
      change("new", { until: "2027-06-01", at: "2027-03-05T10:00:00.000Z" }),
      change("lee", { email: "lee@example.com" }),
    ];
    const effective: StudentsConfig = {
      students: [
        { email: "Pat@example.com", offerings: ["course-a"], until: { "course-a": "2027-06-01" } },
        { email: "lee@example.com", offerings: ["course-a"] },
      ],
    };
    const rows = (today: string) => accessChangeRows(changes, latestAccessChanges(changes), effective, "course-a", today).map((r) => [r.change.id, r.accessNow]);
    assert.deepEqual(rows("2027-06-01"), [
      ["access-new", "has access until 2027-06-01"],
      ["access-kim", "no access"],
      ["access-old", null],
      ["access-lee", "has access"],
    ]);
    assert.deepEqual(rows("2027-06-02")[0], ["access-new", "no access"]);
  });

  it("says what the owner did: the reason, or else the action", () => {
    assert.equal(accessChangeText({ action: "grant" }), "access set");
    assert.equal(accessChangeText({ action: "end" }), "closed");
    assert.equal(accessChangeText({ action: "grant", reason: "added" }), "added");
    assert.equal(accessChangeText({ action: "end", reason: "moved-from" }), "moved to another email");
  });

  it("a payment is marked only by a change made after it, for the same person and course", () => {
    const latest = latestAccessChanges([change("one")]);
    const after = (payment: { email: string; paidAt: string }, offering = "course-a") => changeAfterPayment(latest, payment, offering)?.id;
    assert.equal(after({ email: "Pat@example.com", paidAt: "2027-02-28T10:00:00.000Z" }), "access-one");
    assert.equal(after({ email: "pat@example.com", paidAt: "2027-03-01T10:00:00.000Z" }), undefined);
    assert.equal(after({ email: "kim@example.com", paidAt: "2027-02-28T10:00:00.000Z" }), undefined);
    assert.equal(after({ email: "pat@example.com", paidAt: "2027-02-28T10:00:00.000Z" }, "course-b"), undefined);
  });
});
