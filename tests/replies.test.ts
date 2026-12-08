import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { loadContactReplies, loadQuestionReplies } from "../lib/enrollment-records";
import { writeQuestion, writeQuestionStatus, writeReply } from "../lib/enrollment-writer";
import { LIVE_CAP, LIVE_TTL_SECONDS, liveKey, liveStore, pushLive, readLive, type LiveStore } from "../lib/live-store";
import { questionId, validateQuestion } from "../lib/questions";
import {
  cleanTeamReply,
  composeContactReplyEmail,
  composeReplyNotification,
  composeStudentReplyEmail,
  mergeReplies,
  replyId,
  replyPath,
  serializeReply,
  validateReply,
  type Reply,
} from "../lib/replies";
import { questionRepliesNow, questionsNow } from "../lib/threads";

const QID = questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 1);
const r = (over: Partial<Reply> = {}): Reply => ({
  id: replyId("2027-03-03T09:15:00.123Z", 1),
  parent: QID,
  scope: "spring-2027",
  from: "team",
  by: "owner@example.com",
  message: "See the second lesson: https://example.com/l2",
  at: "2027-03-03T09:15:00.123Z",
  ...over,
});

/** A fake of the Redis lists used by lib/live-store.ts. */
function fakeRedis(opts: { fail?: boolean } = {}) {
  const lists = new Map<string, string[]>();
  const ttl = new Map<string, number>();
  const store: LiveStore = {
    rpush: (async (k: string, ...v: string[]) => {
      if (opts.fail) throw new Error("down");
      lists.set(k, [...(lists.get(k) ?? []), ...v]);
      return lists.get(k)!.length;
    }) as never,
    ltrim: (async (k: string, start: number, end: number) => {
      const l = lists.get(k) ?? [];
      const s = start < 0 ? Math.max(0, l.length + start) : start;
      const e = end < 0 ? l.length + end : end;
      lists.set(k, l.slice(s, e + 1));
      return "OK";
    }) as never,
    expire: (async (k: string, s: number) => {
      ttl.set(k, s);
      return 1;
    }) as never,
    lrange: (async (k: string) => {
      if (opts.fail) throw new Error("down");
      // Upstash parses JSON values: hand back objects, like the real client.
      return (lists.get(k) ?? []).map((x) => JSON.parse(x));
    }) as never,
  };
  return { store, lists, ttl };
}

describe("replies: validation and storage layout", () => {
  it("ids are the time and a number; paths keep a conversation in its question's month folder", () => {
    assert.equal(r().id, "20270303T091500123Z-1");
    assert.equal(replyPath("question", r()), `config/question-replies/spring-2027/2027-03/${QID}/20270303T091500123Z-1.yaml`);
    assert.equal(replyPath("contact", { ...r(), scope: "promo" }), `config/contact-replies/promo/2027-03/${QID}/20270303T091500123Z-1.yaml`);
    assert.doesNotMatch(replyPath("question", r()), /pat|owner|example/);
    assert.throws(() => replyPath("question", { ...r(), parent: "../x" }));
    assert.throws(() => replyPath("question", { ...r(), scope: "../x" }));
    assert.throws(() => replyId("2027-03-03T09:15:00.123Z", 10));
  });

  it("validates who wrote it: a team reply names an admin, a student's names nobody", () => {
    assert.deepEqual(validateReply(r()), r());
    const student = r({ from: "student", by: undefined, message: "Thanks!" });
    delete student.by;
    assert.deepEqual(validateReply(student), student);
    assert.throws(() => validateReply({ ...student, by: "pat@example.com" }), /no author/);
    assert.throws(() => validateReply({ ...r(), by: undefined }), /author/);
    assert.throws(() => validateReply({ ...r(), by: "a@example.com?bcc=x@evil.example" }), /author/);
    assert.throws(() => validateReply({ ...r(), from: "admin" }), /from/);
    assert.throws(() => validateReply({ ...r(), message: " " }), /message/);
    assert.throws(() => validateReply({ ...r(), message: "x".repeat(4001) }), /message/);
    assert.throws(() => validateReply({ ...r(), at: "2027-03-04T00:00:00.000Z" }), /time/);
    assert.throws(() => validateReply({ ...r(), id: "1-1" }), /id/);
    assert.throws(() => validateReply([]));
  });

  it("serializes to YAML that reads back the same", async () => {
    const text = serializeReply(r());
    assert.match(text, /^# The course team's reply/);
    const yaml = (await import("yaml")).default;
    assert.deepEqual(validateReply(yaml.parse(text)), r());
    assert.throws(() => serializeReply({ ...r(), message: "" }));
  });

  it("team replies: plain text, links allowed, at most 4000 characters", () => {
    assert.deepEqual(cleanTeamReply(" See https://example.com\r\nok\u0007 "), { message: "See https://example.com\nok" });
    assert.deepEqual(cleanTeamReply(""), { error: "empty" });
    assert.deepEqual(cleanTeamReply(null), { error: "empty" });
    assert.deepEqual(cleanTeamReply("x".repeat(4001)), { error: "long" });
  });

  it("merges the users source and Redis: no repeats, by conversation, oldest first", () => {
    const a = r();
    const b = r({ id: replyId("2027-03-03T08:00:00.000Z", 1), at: "2027-03-03T08:00:00.000Z", from: "student", by: undefined, message: "First" });
    delete b.by;
    const c = r({ id: replyId("2027-03-03T09:15:00.123Z", 2) }); // same millisecond, next number
    const other = r({ parent: questionId("sam@example.com", "2027-03-02T10:00:00.000Z", 1) });
    const merged = mergeReplies([a, other], [a, b, c]);
    assert.deepEqual(merged.get(QID)!.map((x) => x.id), [b.id, a.id, c.id]);
    assert.equal(merged.get(other.parent)!.length, 1);
    assert.equal(mergeReplies([], []).size, 0);
  });
});

describe("reply emails", () => {
  it("the student's notification holds only a link to the conversation, never the reply", () => {
    const mail = composeReplyNotification({ offering: "spring-2027", offeringTitle: "Spring <Investing>", questionId: QID, siteOrigin: "https://site" });
    assert.equal(mail.subject, "Reply to your question about Spring <Investing>");
    assert.match(mail.text, new RegExp(`Open it here: https://site/offerings/spring-2027/help#q-${QID}`));
    for (const part of [mail.text, mail.html, mail.subject]) assert.doesNotMatch(part, /second lesson|example\.com\/l2/);
    assert.match(mail.html, new RegExp(`href="https://site/offerings/spring-2027/help#q-${QID}"`));
  });

  it("a contact reply carries the reply itself, escaped, with the visitor's message quoted", () => {
    const mail = composeContactReplyEmail({ name: "Sam <b>", message: "Is it <i>online</i>?\nThanks" }, { message: "Yes: <script>x</script> https://example.com/join" }, { title: "Investing & Co" });
    assert.equal(mail.subject, "Re: Is it <i>online</i>?… (Investing & Co)");
    assert.match(mail.text, /^Hi Sam <b>,\n\nYes: <script>x<\/script> https:\/\/example.com\/join/);
    assert.match(mail.text, /> Is it <i>online<\/i>\?\n> Thanks/);
    assert.doesNotMatch(mail.html, /<script>|<i>|<b>/);
    assert.match(mail.html, /&lt;script&gt;x&lt;\/script&gt; https:\/\/example.com\/join/);
    assert.match(mail.html, /Investing &amp; Co/);
  });

  it("a student's follow-up goes to the team with a link to the admin conversation", () => {
    const q = validateQuestion({ id: QID, offering: "spring-2027", topic: "material", email: "pat@example.com", message: "Q", at: "2027-03-02T10:00:00.000Z" });
    const mail = composeStudentReplyEmail(q, { message: "Still <stuck>\nmore" }, { offeringTitle: "Spring", siteOrigin: "https://site" });
    assert.equal(mail.subject, "[Spring] Follow-up: Still <stuck>…");
    assert.match(mail.text, new RegExp(`https://site/admin/offerings/spring-2027/questions\\?show=all#q-${QID}`));
    assert.doesNotMatch(mail.html, /<stuck>/);
  });
});

describe("the instant copy in Redis", () => {
  it("keys hold slugs only; lists are capped and expire", async () => {
    const f = fakeRedis();
    assert.equal(liveKey("help:r", "spring-2027"), "ap:help:r:spring-2027");
    assert.throws(() => liveKey("help:r", "a@b.c"));
    for (let i = 0; i < LIVE_CAP + 3; i++) assert.equal(await pushLive("help:r", "spring-2027", r({ message: `m${i}` }), f.store), true);
    assert.equal(f.lists.get("ap:help:r:spring-2027")!.length, LIVE_CAP);
    assert.equal(f.ttl.get("ap:help:r:spring-2027"), LIVE_TTL_SECONDS);
    assert.ok([...f.lists.keys()].every((k) => !/@|example/.test(k)));
  });

  it("reads back valid, recent items; skips bad and stale ones; Redis missing or down reads as empty", async () => {
    const f = fakeRedis();
    await pushLive("help:r", "spring-2027", r(), f.store);
    await pushLive("help:r", "spring-2027", { ...r(), message: "" }, f.store);
    const now = Date.parse("2027-03-04T00:00:00.000Z");
    assert.deepEqual(await readLive("help:r", "spring-2027", validateReply, f.store, now), [r()]);
    assert.deepEqual(await readLive("help:r", "spring-2027", validateReply, f.store, now + (LIVE_TTL_SECONDS + 3600) * 1000), []);
    assert.deepEqual(await readLive("help:r", "spring-2027", validateReply, null, now), []);
    const down = fakeRedis({ fail: true });
    assert.equal(await pushLive("help:r", "spring-2027", r(), down.store), false);
    assert.deepEqual(await readLive("help:r", "spring-2027", validateReply, down.store, now), []);
    assert.equal(liveStore({}), null);
  });
});

describe("conversations in the private users source, merged with Redis", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "replies-")));
    process.chdir(tmp);
    write(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
    fs.mkdirSync(path.join(tmp, "acme-users"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "acme-content"), { recursive: true });
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("writes each reply once under the first free number, and loads it back", async () => {
    const base = { parent: QID, scope: "spring-2027", from: "team" as const, by: "owner@example.com", message: "Hi", at: "2027-03-03T09:15:00.123Z" };
    const one = await writeReply("acme", "question", base);
    const two = await writeReply("acme", "question", base);
    assert.equal(one.id, "20270303T091500123Z-1");
    assert.equal(two.id, "20270303T091500123Z-2");
    await writeReply("acme", "contact", { ...base, scope: "promo" });
    const files = fs.readdirSync(path.join(tmp, `acme-users/config/question-replies/spring-2027/2027-03/${QID}`));
    assert.deepEqual(files.sort(), ["20270303T091500123Z-1.yaml", "20270303T091500123Z-2.yaml"]);
    assert.equal(loadQuestionReplies("acme", "spring-2027").length, 2);
    assert.equal(loadQuestionReplies("acme", "other").length, 0);
    assert.equal(loadContactReplies("acme", "promo").length, 1);
  });

  it("pages see the repo and Redis together: a question and reply only in Redis show at once, the repo copy wins", async () => {
    const f = fakeRedis();
    const w = await writeQuestion("acme", { offering: "spring-2027", topic: "material", email: "pat@example.com", message: "In the repo", at: "2027-03-02T10:00:00.000Z" });
    assert.equal(w.result, "created");
    const repoQ = w.result === "created" ? w.question : null!;
    // Also in Redis (as after askQuestionAction), plus a newer question only Redis has so far.
    await pushLive("help:q", "spring-2027", repoQ, f.store);
    const fresh = { ...repoQ, id: questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 2), message: "Only in Redis", at: "2027-03-02T11:00:00.000Z" };
    await pushLive("help:q", "spring-2027", fresh, f.store);
    await pushLive("help:st", "spring-2027", { id: repoQ.id, offering: "spring-2027", status: "answered", at: "2027-03-03T10:00:00.000Z", by: "owner@example.com" }, f.store);
    await writeQuestionStatus("acme", { id: fresh.id, offering: "spring-2027", status: "closed", at: "2027-03-03T11:00:00.000Z", by: "owner@example.com" });
    const list = await questionsNow("acme", "spring-2027", f.store);
    assert.deepEqual(list.map((q) => [q.message, q.status]), [["Only in Redis", "closed"], ["In the repo", "answered"]]);

    const stored = await writeReply("acme", "question", { parent: repoQ.id, scope: "spring-2027", from: "team", by: "owner@example.com", message: "Repo", at: "2027-03-03T10:00:00.000Z" });
    await pushLive("help:r", "spring-2027", stored, f.store);
    await pushLive("help:r", "spring-2027", { ...stored, id: replyId("2027-03-03T12:00:00.000Z", 1), at: "2027-03-03T12:00:00.000Z", message: "Redis" }, f.store);
    // Another offering's items in the list are ignored.
    await pushLive("help:r", "spring-2027", { ...stored, scope: "other" }, f.store);
    const threads = await questionRepliesNow("acme", "spring-2027", f.store);
    assert.deepEqual(threads.get(repoQ.id)!.map((x) => x.message), ["Repo", "Redis"]);
    // Without Redis: only the repo.
    assert.deepEqual((await questionsNow("acme", "spring-2027", null)).map((q) => q.message), ["In the repo"]);
  });
});
