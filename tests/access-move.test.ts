import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACCESS_MESSAGES } from "../lib/admin-messages";
import { accessMoveRefusal, type StudentsConfig } from "../lib/students";

const cfg = (students: StudentsConfig["students"]): StudentsConfig => ({ students });
const today = "2027-05-01";

describe("move access to another email: refused when the new email already has access", () => {
  it("a target without access: the move goes ahead", () => {
    const c = cfg([{ email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" } }]);
    assert.equal(accessMoveRefusal(c, "old@mail.net", "new@mail.net", "c", today), null);
  });

  it("a target with access to this offering (unlimited or dated): refused", () => {
    const unlimited = cfg([
      { email: "old@mail.net", offerings: ["c"], until: { c: "2027-06-30" } },
      { email: "new@mail.net", offerings: ["c"] },
    ]);
    assert.equal(accessMoveRefusal(unlimited, "old@mail.net", "new@mail.net", "c", today), "to-has-access");
    const dated = cfg([
      { email: "old@mail.net", offerings: ["c"] },
      { email: "New@Mail.net", offerings: ["c"], until: { c: "2027-05-01" } },
    ]);
    assert.equal(accessMoveRefusal(dated, "old@mail.net", "new@mail.net", "c", today), "to-has-access");
  });

  it("a target whose access ended, or who has another offering only: the move goes ahead", () => {
    const c = cfg([
      { email: "old@mail.net", offerings: ["c"] },
      { email: "ended@mail.net", offerings: ["c"], until: { c: "2027-04-30" } },
      { email: "other@mail.net", offerings: ["other"] },
    ]);
    assert.equal(accessMoveRefusal(c, "old@mail.net", "ended@mail.net", "c", today), null);
    assert.equal(accessMoveRefusal(c, "old@mail.net", "other@mail.net", "c", today), null);
  });

  it("the same email, or an old email without access, as before", () => {
    const c = cfg([{ email: "old@mail.net", offerings: ["c"], until: { c: "2027-01-31" } }]);
    assert.equal(accessMoveRefusal(c, "old@mail.net", "OLD@mail.net", "c", today), "same");
    // An ended access can still be moved (it carries its recordings window).
    assert.equal(accessMoveRefusal(c, "old@mail.net", "new@mail.net", "c", today), null);
    assert.equal(accessMoveRefusal(c, "none@mail.net", "new@mail.net", "c", today), "no-access");
  });

  it("every refusal has an admin message", () => {
    for (const state of ["same", "no-access", "to-has-access"]) assert.ok(ACCESS_MESSAGES[state], state);
  });
});
