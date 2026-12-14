/** Which contact-form conversations "Your messages" shows (#266, lib/my-messages.ts visibleToOwner). */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { lastActivity, visibleToOwner } from "../lib/my-messages";

const typed = { email: "Visitor@Example.com", verified: false };
const team = [{ from: "team" as const }];

test("a message sent signed in is the owner's, answered or not", () => {
  assert.equal(visibleToOwner({ ...typed, verified: true }, [], ["visitor@example.com"]), true);
});

test("a typed address shows only once the team's reply was emailed to it", () => {
  assert.equal(visibleToOwner(typed, [], ["visitor@example.com"]), false);
  assert.equal(visibleToOwner(typed, [{ from: "student" }], ["visitor@example.com"]), false);
  assert.equal(visibleToOwner(typed, team, ["visitor@example.com"]), true);
});

test("never another address, and addresses compare normalized", () => {
  assert.equal(visibleToOwner({ ...typed, verified: true }, team, ["someone@example.com"]), false);
  assert.equal(visibleToOwner({ ...typed, verified: true }, team, []), false);
  assert.equal(visibleToOwner(typed, team, ["  VISITOR@example.com "]), true);
});

test("the newest reply sets the conversation's last activity", () => {
  const message = { at: "2027-03-02T10:00:00.000Z" } as never;
  assert.equal(lastActivity({ message, replies: [] }), "2027-03-02T10:00:00.000Z");
  assert.equal(lastActivity({ message, replies: [{ at: "2027-03-04T10:00:00.000Z" }, { at: "2027-03-03T10:00:00.000Z" }] as never }), "2027-03-04T10:00:00.000Z");
});
