import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { validateAdminsContent } from "../lib/admins";
import { loadQuestions } from "../lib/enrollment-records";
import { writeQuestion, writeQuestionStatus } from "../lib/enrollment-writer";
import { validateOfferingContent } from "../lib/offerings";
import { sendQuestionEmail } from "../lib/question-email";
import { cleanMessage, composeQuestionEmail, DAILY_LIMIT, foldQuestions, helpRecipients, questionId, questionPath, validateQuestion, type Question } from "../lib/questions";

const q = (over: Partial<Question> = {}): Question => ({
  id: questionId("Pat@Mail.net", "2027-03-02T10:00:00.000Z", 1),
  offering: "spring-2027",
  topic: "material",
  page: "l",
  email: "pat@mail.net",
  message: "Why is the yield negative?\nSecond line.",
  at: "2027-03-02T10:00:00.000Z",
  ...over,
});

describe("help questions (#98)", () => {
  it("messages: plain text, no links, at most 4000 characters", () => {
    assert.deepEqual(cleanMessage("  Hi\r\nthere\u0007 "), { message: "Hi\nthere" });
    assert.deepEqual(cleanMessage("   "), { error: "empty" });
    assert.deepEqual(cleanMessage(5), { error: "empty" });
    assert.deepEqual(cleanMessage("x".repeat(4001)), { error: "long" });
    assert.deepEqual(cleanMessage("see https://evil.example"), { error: "links" });
    assert.deepEqual(cleanMessage("see www.evil.example"), { error: "links" });
  });

  it("ids hide the email and number the day's questions; paths stay in the private source layout", () => {
    const id = questionId("Pat@Mail.net", "2027-03-02T10:00:00.000Z", 3);
    assert.match(id, /^20270302-[0-9a-f]{12}-3$/);
    assert.equal(id, questionId("pat@mail.net ", "2027-03-02T23:59:00.000Z", 3));
    assert.equal(questionPath(q()), `config/questions/spring-2027/2027-03/${q().id}.yaml`);
    assert.doesNotMatch(questionPath(q()), /pat|mail/);
    assert.throws(() => validateQuestion({ ...q(), id: "../x" }));
    assert.throws(() => validateQuestion({ ...q(), topic: "spam" }));
  });

  it("routing: owners by default; editors and admin emails when configured; strangers never", () => {
    const admins = validateAdminsContent({
      admins: [
        { email: "Owner@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "spring-2027" } }] },
        { email: "ed@x.com", assignments: [{ role: "editor", scope: { type: "offering", slug: "spring-2027" } }] },
        { email: "other-owner@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "other" } }] },
      ],
    });
    assert.deepEqual(helpRecipients(undefined, admins, "spring-2027", "technical"), ["owner@x.com"]);
    const base = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    const help = validateOfferingContent({ ...base, help: { material: ["owner", "editors"], payment: ["ed@x.com", "stranger@y.com", "other-owner@x.com"] } }).help;
    assert.deepEqual(helpRecipients(help, admins, "spring-2027", "material"), ["ed@x.com", "owner@x.com"]);
    assert.deepEqual(helpRecipients(help, admins, "spring-2027", "payment"), ["ed@x.com"]);
    assert.deepEqual(helpRecipients(help, admins, "spring-2027", "other"), ["owner@x.com"]);
    assert.throws(() => validateOfferingContent({ ...base, help: { spam: ["owner"] } }));
    assert.throws(() => validateOfferingContent({ ...base, help: { material: ["not an email"] } }));
  });

  it("the email: reply-to is the student, the subject is one line, no HTML from the student", async () => {
    const mail = composeQuestionEmail(q({ message: "<b>bold</b> question\nmore" }), { offeringTitle: "Spring", pageTitle: "Lesson L", siteOrigin: "https://site", asker: "pat@mail.net" });
    assert.equal(mail.subject, "[Spring] Course material: <b>bold</b> question…");
    assert.doesNotMatch(mail.html, /<b>bold/);
    assert.match(mail.text, /About: Lesson L \(https:\/\/site\/offerings\/spring-2027\/l\)/);
    let sent: Record<string, unknown> = {};
    const fetch = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;
    assert.equal(await sendQuestionEmail("acme", { ...mail, to: ["owner@x.com"], replyTo: "pat@mail.net" }, { env: { RESEND_API_KEY: "k" }, fetch }), "sent");
    assert.equal(sent.reply_to, "pat@mail.net");
    assert.deepEqual(sent.to, ["owner@x.com"]);
    assert.equal(await sendQuestionEmail("acme", { ...mail, to: ["owner@x.com"], replyTo: "pat@mail.net" }, { env: {} }), "disabled");
  });

  it("status: the latest change wins; questions without one are new", () => {
    const a = q();
    const b = q({ id: questionId("pat@mail.net", a.at, 2), at: "2027-03-02T11:00:00.000Z" });
    const folded = foldQuestions(
      [a, b],
      [
        { id: a.id, offering: a.offering, status: "answered", at: "2027-03-03T10:00:00.000Z", by: "owner@x.com" },
        { id: a.id, offering: a.offering, status: "closed", at: "2027-03-04T10:00:00.000Z", by: "owner@x.com" },
      ]
    );
    assert.deepEqual(folded.map((x) => [x.id, x.status]), [[b.id, "new"], [a.id, "closed"]]);
  });
});

describe("help questions are stored in the private users source", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "help-")));
    process.chdir(tmp);
    write(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
    write(path.join(tmp, "acme-users/config/students.yaml"), "students:\n  - email: pat@mail.net\n    offerings: [spring-2027]\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it(`takes the first free id of the day and stops at ${DAILY_LIMIT}`, async () => {
    const base = { offering: "spring-2027", topic: "technical" as const, email: "pat@mail.net", message: "Can't sign in", at: "2027-03-02T10:00:00.000Z" };
    for (let n = 1; n <= DAILY_LIMIT; n++) {
      const r = await writeQuestion("acme", { ...base, at: `2027-03-02T10:${String(n).padStart(2, "0")}:00.000Z` });
      assert.equal(r.result, "created");
      if (r.result === "created") assert.match(r.question.id, new RegExp(`-${n}$`));
    }
    assert.deepEqual(await writeQuestion("acme", base), { result: "limit" });
    // Another day, or another person, is not limited.
    assert.equal((await writeQuestion("acme", { ...base, at: "2027-03-03T10:00:00.000Z" })).result, "created");
    assert.equal((await writeQuestion("acme", { ...base, email: "sam@mail.net" })).result, "created");

    const files = fs.readdirSync(path.join(tmp, "acme-users/config/questions/spring-2027/2027-03"));
    assert.equal(files.length, DAILY_LIMIT + 2);
    assert.ok(files.every((f) => !/pat|sam|mail/.test(f)));

    const list = loadQuestions("acme", "spring-2027");
    assert.equal(list.length, DAILY_LIMIT + 2);
    const first = list.find((x) => x.id.endsWith("-1") && x.email === "pat@mail.net" && x.at.startsWith("2027-03-02"))!;
    assert.equal(await writeQuestionStatus("acme", { id: first.id, offering: "spring-2027", status: "answered", at: "2027-03-04T10:00:00.000Z", by: "owner@x.com" }), "created");
    assert.equal(loadQuestions("acme", "spring-2027").find((x) => x.id === first.id)!.status, "answered");
    assert.deepEqual(loadQuestions("acme", "other-course"), []);
  });
});
