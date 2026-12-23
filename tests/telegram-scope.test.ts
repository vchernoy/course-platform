/** Telegram groups are assigned to one customer in config/sources.yaml (`telegramChats`, #116). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { handleUpdate, pausedChats, removeExpiredMembers, type BotDeps, type BotUser, type GroupOffering } from "../lib/telegram-bot";
import { offeringUnreadable, telegramGroups } from "../lib/telegram-deps";
import { inviteName, signStartToken } from "../lib/telegram";

const CHAT = "-1001234567890";
const SECRET = "s3cret-s3cret-s3cret-0123";
const UID = "user_2abcDEF0123456789xyzABCDEFg";
const NOW = 1_800_000_000;

const group = (customer: string | null, chatOwner: string | null, slug = "basics", chatId = CHAT): GroupOffering => ({ slug, title: "Investing basics", chatId, customer, chatOwner });

function bot(groups: GroupOffering[], users: Record<string, BotUser> = {}, access = true) {
  const calls: string[] = [];
  const saved: Record<string, unknown>[] = [];
  const deps: BotDeps = {
    call: async (method) => {
      calls.push(method);
      return method === "createChatInviteLink" ? { invite_link: "https://t.me/+personal" } : true;
    },
    getUser: async (id) => users[id] ?? null,
    saveTelegram: async (_id, patch) => {
      saved.push(patch);
    },
    hasAccess: () => access,
    groups: () => groups,
    notifyOwner: async () => undefined,
    linkSecret: SECRET,
    nowSeconds: () => NOW,
  };
  return { deps, calls, saved };
}

const start = () => ({ message: { chat: { id: 111, type: "private" }, from: { id: 111 }, text: `/start ${signStartToken(SECRET, UID, NOW)}` } });
const join = () => ({ chat_join_request: { chat: { id: Number(CHAT) }, from: { id: 111 }, invite_link: { name: inviteName(UID)! } } });
const linked = (chats?: Record<string, string>): BotUser => ({ id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x", ...(chats ? { chats } : {}) } });

describe("a group assigned to one customer", () => {
  it("is paused only for an offering of another (or unknown) customer; an unassigned one never is", () => {
    assert.deepEqual([...pausedChats([group("acme", "acme")])], []);
    assert.deepEqual([...pausedChats([group("acme", null)])], []);
    assert.deepEqual([...pausedChats([group(null, null)])], []);
    assert.deepEqual([...pausedChats([{ slug: "basics", title: "T", chatId: CHAT }])], []);
    assert.deepEqual([...pausedChats([group("other", "acme")])], [CHAT]);
    assert.deepEqual([...pausedChats([group(null, "acme")])], [CHAT]);
    // Named twice: paused whoever it is assigned to.
    assert.deepEqual([...pausedChats([group("acme", "acme"), group("acme", "acme", "advanced")])], [CHAT]);
    // One group's conflict doesn't touch another group.
    assert.deepEqual([...pausedChats([group("other", "acme"), group("other", "other", "advanced", "-1009999999999")])], [CHAT]);
  });

  it("no invites, approvals, declines or removals while another customer's offering names it", async () => {
    const groups = [group("other", "acme")];
    const s = bot(groups, { [UID]: { id: UID, email: "pat@mail.net", telegram: null } });
    await handleUpdate(start(), s.deps);
    assert.deepEqual(s.calls, ["sendMessage"]);

    const j = bot(groups, { [UID]: linked() });
    await handleUpdate(join(), j.deps);
    assert.deepEqual(j.calls, []);
    assert.deepEqual(j.saved, []);

    // The daily cleanup keeps everyone and every record: also people recorded under another offering
    // (the owner's own, which doesn't name the group now), and people without access.
    for (const access of [true, false]) {
      const c = bot(groups, {}, access);
      assert.equal(await removeExpiredMembers([linked({ [CHAT]: "basics" }), linked({ [CHAT]: "owners-course" })], c.deps), 0);
      assert.deepEqual(c.calls, []);
      assert.deepEqual(c.saved, []);
    }
  });

  it("works for the customer's own offering, and as before when nobody lists it", async () => {
    for (const groups of [[group("acme", "acme")], [group("acme", null)]]) {
      const s = bot(groups, { [UID]: { id: UID, email: "pat@mail.net", telegram: null } });
      await handleUpdate(start(), s.deps);
      assert.deepEqual(s.calls, ["createChatInviteLink", "sendMessage"]);

      const j = bot(groups, { [UID]: linked() });
      await handleUpdate(join(), j.deps);
      assert.deepEqual(j.calls, ["approveChatJoinRequest"]);

      const keep = bot(groups);
      assert.equal(await removeExpiredMembers([linked({ [CHAT]: "basics" })], keep.deps), 0);
      const gone = bot(groups, {}, false);
      assert.equal(await removeExpiredMembers([linked({ [CHAT]: "basics" })], gone.deps), 1);
      assert.deepEqual(gone.calls, ["banChatMember", "unbanChatMember"]);
    }
  });
});

describe("nobody is removed while the bot can't tell where they belong", () => {
  it("linking another Telegram account keeps the old one in a paused group", async () => {
    const old: BotUser = { id: UID, email: "pat@mail.net", telegram: { id: 222, linkedAt: "x", chats: { [CHAT]: "basics" } } };
    const s = bot([group("other", "acme")], { [UID]: old });
    await handleUpdate(start(), s.deps);
    assert.deepEqual(s.calls, ["sendMessage"]);
    assert.deepEqual(s.saved, []);
    // Not paused: the switch works as before.
    const ok = bot([group("acme", "acme")], { [UID]: old });
    await handleUpdate(start(), ok.deps);
    assert.deepEqual(ok.calls, ["banChatMember", "unbanChatMember", "createChatInviteLink", "sendMessage"]);
    assert.equal(ok.saved.length, 1);
  });

  it("linking another Telegram account keeps the old one while one of its offerings can't be read", async () => {
    const other = "-1009999999999";
    const old: BotUser = { id: UID, email: "pat@mail.net", telegram: { id: 222, linkedAt: "x", chats: { [other]: "fine", [CHAT]: "basics" } } };
    // The unreadable offering's group is missing from the list; the readable one isn't touched either.
    const s = bot([group("acme", "acme", "fine", other)], { [UID]: old });
    s.deps.offeringUnreadable = (slug) => slug === "basics";
    await handleUpdate(start(), s.deps);
    assert.deepEqual(s.calls, ["sendMessage"]);
    assert.deepEqual(s.saved, []);
    // Readable again: the switch works as before.
    s.deps.offeringUnreadable = () => false;
    await handleUpdate(start(), s.deps);
    assert.deepEqual(s.calls.slice(1, 5), ["banChatMember", "unbanChatMember", "banChatMember", "unbanChatMember"]);
    assert.equal(s.saved.length, 1);
  });

  it("the daily job skips people whose offering can't be read", async () => {
    const broken = bot([]);
    broken.deps.offeringUnreadable = (slug) => slug === "basics";
    assert.equal(await removeExpiredMembers([linked({ [CHAT]: "basics" })], broken.deps), 0);
    assert.deepEqual(broken.calls, []);
    assert.deepEqual(broken.saved, []);
    // An offering that is gone, or no longer names the group, still ends membership.
    assert.equal(await removeExpiredMembers([linked({ [CHAT]: "gone" })], broken.deps), 1);
  });
});

describe("telegramGroups reads who a group is assigned to from sources.yaml", () => {
  const cwd = process.cwd();
  const { error, warn } = console;
  let tmp: string;
  let logged: string[];

  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const offering = (customer: string, slug: string, chatId: string) =>
    write(
      path.join(tmp, customer, "content/offerings", slug, "offering.yaml"),
      `title: ${slug}\nformat: course\ntelegram: {chatId: "${chatId}"}\nmodules:\n  - {slug: m, title: M, lessons: [{slug: l, title: L}]}\n`
    );
  const sources = (acme: string, other = "") =>
    write(
      path.join(tmp, "app/config/sources.yaml"),
      `customers:\n  - id: acme\n${acme}    sources: [{dir: ../acme}]\n  - id: other\n${other}    sources: [{dir: ../other}]\n`
    );

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telegram-scope-")));
    fs.mkdirSync(path.join(tmp, "app"));
    for (const customer of ["acme", "other"]) fs.mkdirSync(path.join(tmp, customer));
    process.chdir(path.join(tmp, "app"));
    logged = [];
    console.error = console.warn = (...args: unknown[]) => void logged.push(args.join(" "));
  });
  afterEach(() => {
    Object.assign(console, { error, warn });
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("the customer's own offering: assigned, not paused, nothing logged", () => {
    sources(`    telegramChats: ["-1002222222222"]\n`);
    offering("acme", "acme-course", "-1002222222222");
    const groups = telegramGroups();
    assert.deepEqual(groups, [{ slug: "acme-course", title: "acme-course", chatId: "-1002222222222", customer: "acme", chatOwner: "acme" }]);
    assert.equal(pausedChats(groups).size, 0);
    assert.deepEqual(logged, []);
  });

  it("another customer's offering: paused and logged", () => {
    sources(`    telegramChats: ["-1002222222222"]\n`);
    offering("other", "other-course", "-1002222222222");
    const groups = telegramGroups();
    assert.deepEqual([...pausedChats(groups)], ["-1002222222222"]);
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /assigned to customer acme.*offering other-course of other.*paused/);
  });

  it("a group nobody lists: not paused, and logged once, not on every update", () => {
    sources("");
    offering("acme", "acme-course", "-1003333333333");
    assert.equal(pausedChats(telegramGroups()).size, 0);
    assert.equal(telegramGroups()[0]!.chatOwner, null);
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /-1003333333333 .*not assigned to a customer yet; it works as before/);
  });

  it("an offering with a mistake is unreadable; a missing one is not", () => {
    sources("");
    offering("acme", "acme-course", "-1003333333333");
    write(path.join(tmp, "acme/content/offerings/broken/offering.yaml"), "title: [\n");
    assert.deepEqual(["acme-course", "broken", "never-was"].map(offeringUnreadable), [false, true, false]);
  });
});
