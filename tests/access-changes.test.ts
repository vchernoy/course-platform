import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "yaml";
import {
  accessChangePath,
  grantRows,
  latestAccessChanges,
  newAccessChangeId,
  serializeAccessChange,
  validateAccessChange,
  withoutOverridden,
  type AccessChange,
} from "../lib/access-changes";
import { writeAccessChange, writeCreditEnrollment, writeEnrollmentRecord } from "../lib/enrollment-writer";
import { emailAccessUntil, emailHasOfferingAccess, loadManualStudentsForCustomer, loadStudentsForCustomer } from "../lib/students";

const ch = (over: Partial<AccessChange> = {}): AccessChange => ({
  id: "access-aaaaaaaaaaaa",
  offering: "c",
  email: "pat@mail.net",
  action: "grant",
  at: "2027-04-01T10:00:00.000Z",
  by: "owner@x.com",
  source: "platform",
  ...over,
});

describe("owners' access changes (student access in the admin)", () => {
  it("validated and round-tripped; stored per course without an email in the path", () => {
    const c = ch({ email: " Pat@Mail.net ", until: "2027-12-31", recordings: [{ joined: "2027-03-01" }, { recordingsUntil: "2028-01-01" }, {}], reason: "extended" });
    const v = validateAccessChange(c);
    assert.equal(v.email, "pat@mail.net");
    assert.deepEqual(validateAccessChange(yaml.parse(serializeAccessChange(v))), v);
    assert.equal(accessChangePath(v), "config/access-changes/c/access-aaaaaaaaaaaa.yaml");
    assert.match(newAccessChangeId(), /^access-[a-z0-9]{12}$/);
    assert.throws(() => validateAccessChange(ch({ action: "end", until: "2027-12-31" })), /only for action: grant/);
    assert.throws(() => validateAccessChange(ch({ action: "nope" as never })), /action/);
    assert.throws(() => validateAccessChange(ch({ offering: "../x" })), /offering/);
    assert.throws(() => validateAccessChange(ch({ until: "31.12.2027" })), /until/);
    assert.throws(() => validateAccessChange(ch({ at: "yesterday" })), /at must/);
    assert.throws(() => accessChangePath({ id: "access-x", offering: "c" }));
  });

  it("the latest change per email and course wins; it overrides only ways in that started before it", () => {
    const latest = latestAccessChanges([
      ch({ id: "access-aaaaaaaaaaa1", action: "end", at: "2027-04-02T00:00:00.000Z" }),
      ch({ id: "access-aaaaaaaaaaa2", until: "2027-05-01" }),
      ch({ id: "access-aaaaaaaaaaa3", email: "kim@mail.net", offering: "other", action: "end" }),
    ]);
    assert.equal(latest.size, 2);
    const rows = [
      { email: "pat@mail.net", offerings: ["c", "d"], until: { c: "2099-01-01" }, recordings: { c: [{ joined: "2027-01-01" }], d: [{}] } },
      { email: "PAT@mail.net", offerings: ["c"] },
    ];
    // Row 0 started before the change: loses course c (and its dates), keeps d. Row 1 started after it.
    const since = ["2027-01-01T00:00:00.000Z", "2027-05-01T00:00:00.000Z"];
    assert.deepEqual(withoutOverridden(rows, latest, (_r, i) => since[i]), [
      { email: "pat@mail.net", offerings: ["d"], recordings: { d: [{}] } },
      { email: "PAT@mail.net", offerings: ["c"] },
    ]);
    // students.yaml rows have no date: any change overrides them.
    assert.deepEqual(withoutOverridden([{ email: "pat@mail.net", offerings: ["c"] }], latest), []);
    assert.deepEqual(grantRows(latest), []); // the latest change for pat is "end"
    const granted = latestAccessChanges([ch({ until: "2027-12-31" })]);
    assert.deepEqual(grantRows(granted), [{ email: "pat@mail.net", offerings: ["c"], until: { c: "2027-12-31" }, recordings: { c: [{ joined: "2027-04-01" }] } }]);
    // Same time: the later id wins, whatever the file order.
    const tie = [ch({ id: "access-bbbbbbbbbbbb", action: "end" }), ch({ id: "access-aaaaaaaaaaaa" })];
    assert.equal(latestAccessChanges(tie).get("pat@mail.net\nc")!.action, "end");
    assert.equal(latestAccessChanges([...tie].reverse()).get("pat@mail.net\nc")!.action, "end");
  });

  describe("with the platform's loaders", () => {
    let tmp: string;
    const origCwd = process.cwd();
    const put = (rel: string, body: string) => {
      const file = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body, "utf8");
    };
    beforeEach(() => {
      tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "access-changes-")));
      process.chdir(tmp);
      put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
      put("acme-content/content/offerings/c/offering.yaml", "title: C\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n");
      put("acme-content/content/offerings/c/m/l.mdx", "Hi\n");
      put("acme-users/config/students.yaml", "students:\n  - email: helper@example.com\n    offerings: [c]\n");
    });
    afterEach(() => {
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it("close, add, extend, move; buying again after a close counts", async () => {
      await writeEnrollmentRecord("acme", { email: "pat@mail.net", offering: "c", until: "2099-01-01", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: "cs_test_aaaaaaaaaaaa", source: "stripe" });
      assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);

      // Close a paid student's access, and a students.yaml row.
      await writeAccessChange("acme", ch({ id: "access-000000000001", action: "end", reason: "closed" }));
      await writeAccessChange("acme", ch({ id: "access-000000000002", email: "helper@example.com", action: "end" }));
      assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
      assert.equal(emailHasOfferingAccess("helper@example.com", "c"), false);

      // Buying again later restores it.
      await writeEnrollmentRecord("acme", { email: "pat@mail.net", offering: "c", until: "2099-06-01", paidAt: "2027-05-01T10:00:00.000Z", stripeSession: "cs_test_bbbbbbbbbbbb", source: "stripe" });
      assert.equal(emailAccessUntil("pat@mail.net", "c"), "2099-06-01");

      // Add someone without payment: counts as added by hand too (e.g. for the Zoom refund check).
      await writeAccessChange("acme", ch({ id: "access-000000000003", email: "new@mail.net", until: "2099-02-01", reason: "added" }));
      assert.equal(emailAccessUntil("new@mail.net", "c"), "2099-02-01");
      assert.ok(loadManualStudentsForCustomer("acme").students.some((s) => s.email === "new@mail.net"));

      // Shorten: the owner's date wins over the payment's (not the most generous one).
      await writeAccessChange("acme", ch({ id: "access-000000000004", at: "2027-06-01T00:00:00.000Z", until: "2099-01-15", recordings: [{ joined: "2027-03-01" }], reason: "extended" }));
      assert.equal(emailAccessUntil("pat@mail.net", "c"), "2099-01-15");
      assert.deepEqual(loadStudentsForCustomer("acme").students.find((s) => s.email === "pat@mail.net")?.recordings, { c: [{ joined: "2027-03-01" }] });

      // Move to another email: grant the new one, end the old one.
      const at = "2027-07-01T00:00:00.000Z";
      await writeAccessChange("acme", ch({ id: "access-000000000005", at, email: "pat.new@mail.net", until: "2099-01-15", recordings: [{ joined: "2027-03-01" }], reason: "moved-to" }));
      await writeAccessChange("acme", ch({ id: "access-000000000006", at, action: "end", reason: "moved-from" }));
      assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
      assert.equal(emailAccessUntil("pat.new@mail.net", "c"), "2099-01-15");
      assert.deepEqual(loadStudentsForCustomer("acme").students.find((s) => s.email === "pat.new@mail.net")?.recordings, { c: [{ joined: "2027-03-01" }] });
      // A rewrite of the same change is refused.
      assert.equal(await writeAccessChange("acme", ch({ id: "access-000000000006", at, action: "end" })), "exists");
    });

    it("a credit enrollment after a close counts; one before it doesn't", async () => {
      await writeCreditEnrollment("acme", { creditId: "credit-aaaaaaaaaaaa", email: "pat@mail.net", offering: "c", enrolledAt: "2027-03-01T00:00:00.000Z", source: "credit" });
      await writeAccessChange("acme", ch({ action: "end" }));
      assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), false);
      assert.ok(!loadManualStudentsForCustomer("acme").students.some((s) => s.email === "pat@mail.net"));
      await writeCreditEnrollment("acme", { creditId: "credit-bbbbbbbbbbbb", email: "pat@mail.net", offering: "c", enrolledAt: "2027-05-01T00:00:00.000Z", source: "credit" });
      assert.equal(emailHasOfferingAccess("pat@mail.net", "c"), true);
    });
  });
});
