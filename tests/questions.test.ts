import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { validateAdminsContent } from "../lib/admins";
import { loadQuestions } from "../lib/enrollment-records";
import { contactMessageInSource, questionInSource, writeContactMessage, writeQuestion, writeQuestionStatus } from "../lib/enrollment-writer";
import { validateOfferingContent } from "../lib/offerings";
import { sendQuestionEmail } from "../lib/question-email";
import { cleanMessage, composeQuestionEmail, DAILY_LIMIT, foldQuestions, helpRecipients, questionId, questionPath, validateQuestion, type Question } from "../lib/questions";
import { withPrivateRepo } from "./fake-private-repo";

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

  it("reads one question or contact message back from the source by its id (replies by email)", async () => {
    const w = await writeQuestion("acme", { offering: "spring-2027", topic: "technical", email: "pat@mail.net", message: "Can't sign in", at: "2027-03-31T23:59:00.000Z" });
    assert.equal(w.result, "created");
    if (w.result !== "created") return;
    assert.deepEqual(await questionInSource("acme", "spring-2027", w.question.id), w.question);
    assert.equal(await questionInSource("acme", "other-course", w.question.id), null);
    assert.equal(await questionInSource("acme", "spring-2027", w.question.id.replace(/-1$/, "-2")), null);
    const c = await writeContactMessage("acme", { site: "promo", page: "index", email: "visitor@example.com", verified: false, message: "Hi", at: "2027-03-02T10:00:00.000Z" });
    assert.equal(c.result, "created");
    if (c.result !== "created") return;
    assert.deepEqual(await contactMessageInSource("acme", "promo", c.message.id), c.message);
    assert.equal(await contactMessageInSource("acme", "other-site", c.message.id), null);
  });
});

describe("help questions in a GitHub source spare the enrollments token (#103)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "help-gh-")));
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        path: data\n        tokenEnv: GITHUB_TOKEN_ACME\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "ghp_writer" };
  const q = { offering: "spring-2027", topic: "technical" as const, email: "pat@example.com", message: "Can't sign in", at: "2027-03-02T10:00:00.000Z" };
  const dirUrl = "https://api.github.com/repos/acme/users/contents/data/config/questions/spring-2027/2027-03?ref=main";

  /** A repo where `existing` question files are already in the month's folder. */
  function repo(existing: string[]) {
    const calls: { url: string; method: string }[] = [];
    const files = new Set(existing.map((id) => `${id}.yaml`));
    const fake = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "GET" && url === dirUrl) return Response.json([...files].map((name) => ({ name, type: "file" })));
      const name = decodeURIComponent(url.split("?")[0]!.split("/").at(-1)!);
      if (method === "PUT") {
        if (files.has(name)) return new Response("", { status: 422 });
        files.add(name);
        return new Response("", { status: 201 });
      }
      return new Response("", { status: files.has(name) ? 200 : 404 });
    }) as unknown as typeof fetch;
    return { fake: withPrivateRepo(fake), calls };
  }
  const today = (n: number) => questionId(q.email, q.at, n);

  it("over the daily limit: one listing, no writes", async () => {
    const r = repo([...Array.from({ length: DAILY_LIMIT }, (_, i) => today(i + 1)), questionId("sam@example.com", q.at, 1)]);
    assert.deepEqual(await writeQuestion("acme", q, { fetch: r.fake, env }), { result: "limit" });
    assert.deepEqual(r.calls, [{ url: dirUrl, method: "GET" }]);
  });

  it("under the limit: writes the first free id straight away", async () => {
    const r = repo([today(1), today(2), today(3)]);
    const w = await writeQuestion("acme", q, { fetch: r.fake, env });
    assert.equal(w.result, "created");
    if (w.result === "created") assert.equal(w.question.id, today(4));
    assert.deepEqual(r.calls.map((c) => c.method), ["GET", "PUT"]);
  });

  it("a month folder of 1,000+ questions (cut off by the contents API) is read through its git tree", async () => {
    const SHA = "a".repeat(40);
    const older = Array.from({ length: 1000 }, (_, i) => questionId(`p${i}@example.com`, "2027-03-01T10:00:00.000Z", 1));
    const all = [...older, ...Array.from({ length: DAILY_LIMIT }, (_, i) => today(i + 1))];
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === dirUrl) return Response.json(older.map((id) => ({ name: `${id}.yaml`, type: "file" }))); // sorted by name: today's are cut off
      if (url === "https://api.github.com/repos/acme/users/contents/data/config/questions/spring-2027?ref=main") return Response.json([{ name: "2027-03", type: "dir", sha: SHA }]);
      if (url === `https://api.github.com/repos/acme/users/git/trees/${SHA}`) return Response.json({ truncated: false, tree: all.map((id) => ({ path: `${id}.yaml`, type: "blob" })) });
      return new Response("", { status: 422 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await writeQuestion("acme", q, { fetch: fake, env }), { result: "limit" });
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c.startsWith("GET ")));
  });

  it("a failed listing only costs the old way: ids are still tried one by one", async () => {
    const r = repo([today(1)]);
    const failing = (async (url: string, init?: RequestInit) => (url === dirUrl ? new Response("", { status: 500 }) : r.fake(url, init))) as unknown as typeof fetch;
    const w = await writeQuestion("acme", q, { fetch: failing, env });
    assert.equal(w.result === "created" && w.question.id, today(2));
  });
});

describe("reading one question back from a GitHub source", () => {
  let tmp: string;
  const origCwd = process.cwd();
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "help-gh-read-")));
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        path: data\n        tokenEnv: GITHUB_TOKEN_ACME\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "ghp_writer" };
  const id = questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 1);
  const url = `https://api.github.com/repos/acme/users/contents/data/config/questions/spring-2027/2027-03/${id}.yaml?ref=main`;
  const q: Question = { id, offering: "spring-2027", topic: "technical", email: "pat@example.com", message: "Can't sign in", at: "2027-03-02T10:00:00.000Z" };

  it("from its month's folder: the question, null when absent, a throw when GitHub fails", async () => {
    const answer = (status: number, body = "") => (async (u: string) => {
      assert.equal(u, url);
      return new Response(body, { status });
    }) as unknown as typeof fetch;
    const { serializeQuestion } = await import("../lib/questions");
    assert.deepEqual(await questionInSource("acme", "spring-2027", id, { fetch: answer(200, serializeQuestion(q)), env }), q);
    assert.equal(await questionInSource("acme", "spring-2027", id, { fetch: answer(404), env }), null);
    await assert.rejects(questionInSource("acme", "spring-2027", id, { fetch: answer(502), env }), /HTTP 502/);
  });
});
