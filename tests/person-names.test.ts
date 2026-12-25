import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import yaml from "yaml";
import { loadAccountNames, loadContactMessages, loadCreditEnrollments, loadQuestions } from "../lib/enrollment-records";
import { writeContactMessage, writeCredit, writeCreditEnrollment, writeQuestion, writeSubscriberRecord } from "../lib/enrollment-writer";
import { householdHostKey } from "../lib/household";
import { isKnownPerson, loadPersonNames, nameOf, personNames } from "../lib/person-names";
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

  it("a checkout name comes before the account's, and that before past students", () => {
    const names = personNames(
      [{ email: "ann@mail.net", name: "Ann Lee", paidAt: "2027-03-01T00:00:00.000Z" }],
      [{ email: "bob@mail.net", name: "Bob XL" }, { email: "kim@mail.net", name: "Kim XL" }],
      [{ email: "Ann@mail.net", name: "Annie" }, { email: "bob@mail.net", name: "Bob" }, { email: "BOB@mail.net", name: "Bob Ray" }],
    );
    assert.deepEqual([...names].sort(), [["ann@mail.net", "Ann Lee"], ["bob@mail.net", "Bob Ray"], ["kim@mail.net", "Kim XL"]]);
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

describe("names kept in the users source (#400)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const users = (rel: string) => path.join(tmp, "acme-users", rel);
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "names-")));
    process.chdir(tmp);
    write(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n        enrollments: true\n");
    fs.mkdirSync(users("config"), { recursive: true });
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const AT = "2027-03-02T10:00:00.000Z";
  const question = { offering: "course", topic: "technical" as const, message: "Hi", at: AT };
  const contact = { site: "promo", page: "index", message: "Hi", at: AT };

  it("every record of a signed-in person gives their name, hostile characters included", async () => {
    const name = `Ann "O'Neil": {x} # Ли`;
    await writeQuestion("acme", { ...question, email: "q@mail.net", name });
    await writeSubscriberRecord("acme", { email: "s@mail.net", name, topic: "all", source: "/p/course", subscribedAt: AT });
    await writeCreditEnrollment("acme", { creditId: "credit-abcdefghijkl", email: "e@mail.net", name, offering: "course", enrolledAt: AT, source: "credit" });
    await writeCredit("acme", { id: "credit-abcdefghijkm", email: "c@mail.net", name, percent: 100, offerings: "all", createdAt: AT, source: "platform" });
    await writeContactMessage("acme", { ...contact, email: "v@mail.net", name, verified: true });
    const names = loadPersonNames("acme");
    for (const who of ["q", "s", "e", "c", "v"]) assert.equal(nameOf(names, `${who}@mail.net`), name, who);
  });

  it("a name typed by someone signed out stays on their message: it names nobody, whoever's email they typed", async () => {
    await writeContactMessage("acme", { ...contact, email: "new@mail.net", name: "New Person", verified: false });
    await writeContactMessage("acme", { ...contact, email: "ann@mail.net", name: "Mallory", verified: false });
    await writeQuestion("acme", { ...question, email: "ann@mail.net", name: "Ann Lee", at: "2027-03-01T10:00:00.000Z" });
    const names = loadPersonNames("acme");
    assert.equal(nameOf(names, "ann@mail.net"), "Ann Lee");
    assert.equal(nameOf(names, "new@mail.net"), undefined);
    assert.equal(loadContactMessages("acme", { site: "promo" }).find((m) => m.email === "ann@mail.net")!.name, "Mallory");
  });

  it("the account's name, the latest one, comes before a name typed while signed in", async () => {
    await writeQuestion("acme", { ...question, email: "ann@mail.net", name: "Ann Lee", at: "2027-03-01T10:00:00.000Z" });
    await writeQuestion("acme", { ...question, email: "ann@mail.net", name: "Ann Ray", at: "2027-03-05T10:00:00.000Z" });
    await writeContactMessage("acme", { ...contact, email: "ann@mail.net", name: "me", verified: true, at: "2027-03-09T10:00:00.000Z" });
    assert.equal(nameOf(loadPersonNames("acme"), "ann@mail.net"), "Ann Ray");
  });

  it("old records without a name stay valid, and an unusable name never costs the record", async () => {
    await writeQuestion("acme", { ...question, email: "old@mail.net" });
    await writeSubscriberRecord("acme", { email: "old@mail.net", topic: "all", source: "/p/course", subscribedAt: AT });
    const enrollment = { creditId: "credit-abcdefghijkl", email: "old@mail.net", offering: "course", enrolledAt: AT, source: "credit" };
    write(users("config/credit-enrollments/credit-abcdefghijkl.yaml"), yaml.stringify({ ...enrollment, name: 7 }));
    write(users("config/credit-enrollments/credit-abcdefghijkm.yaml"), yaml.stringify({ ...enrollment, creditId: "credit-abcdefghijkm", name: "x".repeat(5000) }));
    assert.equal(loadQuestions("acme", "course").length, 1);
    assert.deepEqual(loadCreditEnrollments("acme").map((e) => e.name?.length), [undefined, 100]);
    assert.deepEqual(loadAccountNames("acme"), [{ email: "old@mail.net", name: "x".repeat(100) }]);
    assert.ok(isKnownPerson("acme", "OLD@mail.net"));
    assert.ok(!isKnownPerson("acme", "new@mail.net"));
  });

  it("knows everyone in the customer's access data, and nobody who only wrote or signed up", async () => {
    write(users("config/students.yaml"), "students:\n  - email: Manual@mail.net\n    offerings:\n      - offering: course\n        until: 2020-01-01\n");
    const session = "cs_test_aaaaaaaaaaaa";
    write(users(`config/enrollments/2027-03/${session}.yaml`), yaml.stringify({ email: "payer@mail.net", offering: "course", paidAt: AT, stripeSession: session, source: "stripe" }));
    const event = { offering: "course", kind: "approve", relation: "spouse", at: AT, by: "owner@mail.net" };
    write(users(`config/household/${session}/0001.yaml`), yaml.stringify({ ...event, stripeSession: session, email: "Member@mail.net" }));
    const hostKey = householdHostKey("course", "host@mail.net");
    write(users(`config/household/${hostKey}/0001.yaml`), yaml.stringify({ ...event, stripeSession: hostKey, host: "host@mail.net", email: "child@mail.net" }));
    write(users("config/access-changes/course/access-abcdefghijkl.yaml"), yaml.stringify({ id: "access-abcdefghijkl", offering: "course", email: "granted@mail.net", action: "grant", at: AT, by: "owner@mail.net", source: "platform" }));
    await writeCredit("acme", { id: "credit-abcdefghijkm", email: "credit@mail.net", percent: 100, offerings: "all", createdAt: AT, source: "platform" });
    write(users("config/past-students.yaml"), "- email: past@mail.net\n  purchases: []\n");
    for (const who of ["manual", "payer", "member", "host", "child", "granted", "credit", "past"]) assert.ok(isKnownPerson("acme", ` ${who}@MAIL.net`), who);
    await writeContactMessage("acme", { ...contact, email: "guest@mail.net", name: "Pat", verified: false });
    for (const who of ["guest", "owner"]) assert.ok(!isKnownPerson("acme", `${who}@mail.net`), who);
  });
});
