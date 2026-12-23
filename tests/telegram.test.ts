import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateOfferingContent } from "../lib/offerings";
import { inviteName, parseTelegramChatId, parseTelegramLink, signStartToken, startLink, telegramConfig, telegramLinkSecret, userFromInviteName, verifyStartToken, webhookSecretMatches } from "../lib/telegram";
import { handleUpdate, removeExpiredMembers, type BotDeps, type BotUser } from "../lib/telegram-bot";

const SECRET = "s3cret-s3cret-s3cret-0123";
const UID = "user_2abcDEF0123456789xyzABCDEFg";
const NOW = 1_800_000_000;
const CHAT = "-1001234567890";

function fakeDeps(users: Record<string, BotUser>, access: Record<string, string[]>, failing: string[] = [], failSave = false) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const saved: { userId: string; patch: Record<string, unknown> }[] = [];
  const notes: string[] = [];
  const deps: BotDeps = {
    call: async (method, body) => {
      calls.push({ method, body });
      if (failing.includes(method)) throw new Error(`Telegram ${method}: Bad Request`);
      return method === "createChatInviteLink" ? { invite_link: "https://t.me/+personal" } : true;
    },
    getUser: async (id) => users[id] ?? null,
    saveTelegram: async (userId, patch) => {
      if (failSave) throw new Error("Clerk down");
      saved.push({ userId, patch });
    },
    hasAccess: (email, offering) => (access[email] ?? []).includes(offering),
    groups: () => [
      { slug: "basics", title: "Investing basics", chatId: CHAT },
      { slug: "advanced", title: "Advanced", chatId: "-1009999999999" },
    ],
    notifyOwner: async (t) => {
      notes.push(t);
    },
    linkSecret: SECRET,
    nowSeconds: () => NOW,
  };
  return { deps, calls, saved, notes };
}

const start = (text: string, fromId = 111) => ({ message: { chat: { id: fromId, type: "private" }, from: { id: fromId, username: "pat" }, text } });
const join = (fromId: number, name?: string, chatId = CHAT) => ({ chat_join_request: { chat: { id: Number(chatId) }, from: { id: fromId, username: "pat" }, user_chat_id: fromId, ...(name ? { invite_link: { name } } : {}) } });

describe("telegram bot (#97)", () => {
  it("config needs token, username and a long secret", () => {
    assert.equal(telegramConfig({}), null);
    assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_BOT_USERNAME: "my_bot", TELEGRAM_WEBHOOK_SECRET: "short" }), null);
    const c = telegramConfig({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_BOT_USERNAME: "@my_bot", TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_OWNER_CHAT_ID: "42" })!;
    assert.deepEqual(c, { token: "t", username: "my_bot", webhookSecret: SECRET, ownerChatId: "42" });
    assert.ok(webhookSecretMatches(c, SECRET));
    assert.ok(!webhookSecretMatches(c, null));
    assert.ok(!webhookSecretMatches(c, SECRET + "x"));
  });

  it("start tokens: fit Telegram's 64 characters, expire, can't be forged", () => {
    const t = signStartToken(SECRET, UID, NOW)!;
    assert.ok(t.length <= 64 && /^[A-Za-z0-9_-]+$/.test(t), t);
    assert.equal(verifyStartToken(SECRET, t, NOW + 60), UID);
    assert.equal(verifyStartToken(SECRET, t, NOW + 31 * 60), null);
    assert.equal(verifyStartToken("other-secret-other-secret", t, NOW), null);
    assert.equal(verifyStartToken(SECRET, t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), NOW), null);
    assert.equal(verifyStartToken(SECRET, undefined, NOW), null);
    assert.equal(signStartToken(SECRET, "not-a-clerk-id", NOW), null);
    assert.equal(startLink({ token: "x", username: "my_bot", webhookSecret: SECRET }, t), `https://t.me/my_bot?start=${t}`);
    assert.equal(userFromInviteName(inviteName(UID)!), UID);
    assert.equal(userFromInviteName("x"), null);
  });

  it("start links use TELEGRAM_LINK_SECRET when it is set, else the webhook secret as before", async () => {
    const config = { webhookSecret: SECRET };
    assert.equal(telegramLinkSecret(config, {}), SECRET);
    assert.equal(telegramLinkSecret(config, { TELEGRAM_LINK_SECRET: "  " }), SECRET);
    const own = telegramLinkSecret(config, { TELEGRAM_LINK_SECRET: " another-long-secret " });
    assert.equal(own, "own:another-long-secret");
    // The same value in both variables is still a different key.
    assert.notEqual(telegramLinkSecret(config, { TELEGRAM_LINK_SECRET: SECRET }), SECRET);

    // The bot reads links with the key they were signed with; a link of the other key links nobody.
    const users = { [UID]: { id: UID, email: "pat@mail.net", telegram: null } };
    const f = fakeDeps(users, { "pat@mail.net": ["basics"] });
    f.deps.linkSecret = own;
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), f.deps);
    assert.equal(f.saved.length, 0);
    await handleUpdate(start(`/start ${signStartToken(own, UID, NOW)}`), f.deps);
    assert.equal(f.saved.length, 1);
  });

  it("offering.yaml telegram.chatId and stored links are validated", () => {
    assert.equal(parseTelegramChatId(-1001234567890), CHAT);
    assert.equal(parseTelegramChatId("12345"), null);
    const base = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    assert.deepEqual(validateOfferingContent({ ...base, telegram: { chatId: CHAT } }).telegram, { chatId: CHAT });
    assert.throws(() => validateOfferingContent({ ...base, telegram: { chatId: "https://t.me/+abc" } }));
    assert.deepEqual(parseTelegramLink({ id: 5, username: "pat", linkedAt: "x", chats: { [CHAT]: "basics", bad: "y" } }), { id: 5, username: "pat", linkedAt: "x", chats: { [CHAT]: "basics" } });
    assert.equal(parseTelegramLink({ id: "5", linkedAt: "x" }), null);
  });

  it("/start with a valid token links the account and sends personal links only for groups the person may join", async () => {
    const f = fakeDeps({ [UID]: { id: UID, email: "pat@mail.net", telegram: null } }, { "pat@mail.net": ["basics"] });
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), f.deps);
    assert.deepEqual(f.saved[0]!.patch.id, 111);
    const invites = f.calls.filter((c) => c.method === "createChatInviteLink");
    assert.equal(invites.length, 1);
    assert.equal(invites[0]!.body.chat_id, CHAT);
    assert.equal(invites[0]!.body.creates_join_request, true);
    assert.equal(invites[0]!.body.name, inviteName(UID));
    assert.doesNotMatch(JSON.stringify(invites[0]!.body), /@mail/);
    assert.match(String(f.calls.at(-1)!.body.text), /Investing basics: https:\/\/t\.me\/\+personal/);
  });

  it("a bare /start (Telegram's Start button) explains how to join, not that a link expired", async () => {
    const f = fakeDeps({}, {});
    await handleUpdate(start("/start"), f.deps);
    assert.equal(f.saved.length, 0);
    assert.equal(f.calls.length, 1);
    assert.match(String(f.calls[0]!.body.text), /open the course page on the site/);
  });

  it("/start with a bad or expired token links nothing", async () => {
    const f = fakeDeps({}, {});
    await handleUpdate(start("/start nope"), f.deps);
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW - 3600)}`), f.deps);
    assert.equal(f.saved.length, 0);
    assert.ok(f.calls.every((c) => c.method === "sendMessage"));
  });

  it("a join request is approved only from the linked account of the user the link was made for, with access", async () => {
    const users = { [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x" } } };
    const ok = fakeDeps(users, { "pat@mail.net": ["basics"] });
    await handleUpdate(join(111, inviteName(UID)!), ok.deps);
    assert.equal(ok.calls[0]!.method, "approveChatJoinRequest");
    assert.deepEqual(ok.saved[0]!.patch, { chats: { [CHAT]: "basics" } });
    assert.match(ok.notes[0]!, /Joined Investing basics: @pat \(pat@mail\.net\)/);

    // A forwarded link: someone else's Telegram account.
    const fwd = fakeDeps(users, { "pat@mail.net": ["basics"] });
    await handleUpdate(join(222, inviteName(UID)!), fwd.deps);
    assert.equal(fwd.calls[0]!.method, "declineChatJoinRequest");
    assert.equal(fwd.calls[1]!.body.chat_id, 222);
    assert.equal(fwd.saved.length, 0);

    // No access any more (refund), or not through the site at all.
    const gone = fakeDeps(users, {});
    await handleUpdate(join(111, inviteName(UID)!), gone.deps);
    assert.equal(gone.calls[0]!.method, "declineChatJoinRequest");
    const plain = fakeDeps(users, { "pat@mail.net": ["basics"] });
    await handleUpdate(join(111), plain.deps);
    assert.equal(plain.calls[0]!.method, "declineChatJoinRequest");

    // The offering is a draft or not open yet (#73): no new members.
    const draft = fakeDeps(users, { "pat@mail.net": ["basics"] });
    draft.deps.joinOpen = (o) => o !== "basics";
    await handleUpdate(join(111, inviteName(UID)!), draft.deps);
    assert.equal(draft.calls[0]!.method, "declineChatJoinRequest");
    assert.equal(draft.saved.length, 0);

    // Not a course group: left alone.
    const other = fakeDeps(users, {});
    await handleUpdate(join(111, inviteName(UID)!, "-1005555555555"), other.deps);
    assert.equal(other.calls.length, 0);
  });

  it("linking another Telegram account removes the old one from its groups", async () => {
    const f = fakeDeps({ [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 999, linkedAt: "x", chats: { [CHAT]: "basics" } } } }, { "pat@mail.net": ["basics"] });
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), f.deps);
    assert.deepEqual(f.calls.slice(0, 2).map((c) => [c.method, c.body.user_id]), [["banChatMember", 999], ["unbanChatMember", 999]]);
    assert.equal(f.saved[0]!.patch.chats, null);
  });

  it("a start link is single use: once linked, it (or an older one) can't link another account; a new link can", async () => {
    const users: Record<string, BotUser> = { [UID]: { id: UID, email: "pat@mail.net", telegram: null } };
    const f = fakeDeps(users, { "pat@mail.net": ["basics"] });
    f.deps.saveTelegram = async (userId, patch) => {
      f.saved.push({ userId, patch });
      users[userId] = { ...users[userId]!, telegram: { id: patch.id as number, linkedAt: patch.linkedAt as string } };
    };
    const older = signStartToken(SECRET, UID, NOW - 120)!;
    const used = signStartToken(SECRET, UID, NOW - 60)!;
    await handleUpdate(start(`/start ${used}`), f.deps); // the student links 111 at NOW
    assert.equal(users[UID]!.telegram!.id, 111);
    assert.equal(f.saved.length, 1);

    // The same link leaked (still within its 30 minutes), and an older unused one: neither links 222.
    for (const t of [used, older]) {
      f.calls.length = 0;
      await handleUpdate(start(`/start ${t}`, 222), f.deps);
      assert.equal(users[UID]!.telegram!.id, 111);
      assert.deepEqual(f.calls.map((c) => c.method), ["sendMessage"]);
      assert.match(String(f.calls[0]!.body.text), /already used/);
    }
    // Not even again from the same account.
    await handleUpdate(start(`/start ${used}`, 111), f.deps);
    assert.equal(f.saved.length, 1);

    // A new link from the course page relinks on purpose.
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW + 1)}`, 222), { ...f.deps, nowSeconds: () => NOW + 2 });
    assert.equal(users[UID]!.telegram!.id, 222);
  });

  it("the daily cleanup removes people without access and keeps the rest", async () => {
    const users: BotUser[] = [
      { id: "user_a1234567890", email: "keep@mail.net", telegram: { id: 1, linkedAt: "x", chats: { [CHAT]: "basics" } } },
      { id: "user_b1234567890", email: "gone@mail.net", telegram: { id: 2, username: "gone", linkedAt: "x", chats: { [CHAT]: "basics" } } },
      { id: "user_c1234567890", email: "nolink@mail.net", telegram: null },
    ];
    const f = fakeDeps({}, { "keep@mail.net": ["basics"] });
    assert.equal(await removeExpiredMembers(users, f.deps), 1);
    assert.deepEqual(f.calls.map((c) => [c.method, c.body.user_id]), [["banChatMember", 2], ["unbanChatMember", 2]]);
    assert.deepEqual(f.saved, [{ userId: "user_b1234567890", patch: { chats: { [CHAT]: null } } }]);
    assert.match(f.notes[0]!, /Removed from Investing basics: @gone/);
  });

  it("members of a chat no offering uses any more are removed too", async () => {
    const users: BotUser[] = [{ id: "user_b1234567890", email: "keep@mail.net", telegram: { id: 2, linkedAt: "x", chats: { "-1003333333333": "basics" } } }];
    const f = fakeDeps({}, { "keep@mail.net": ["basics"] });
    assert.equal(await removeExpiredMembers(users, f.deps), 1);
    assert.deepEqual(f.calls.map((c) => [c.method, c.body.chat_id]), [["banChatMember", "-1003333333333"], ["unbanChatMember", "-1003333333333"]]);
    assert.deepEqual(f.saved, [{ userId: "user_b1234567890", patch: { chats: { "-1003333333333": null } } }]);
  });

  it("a removal Telegram refuses keeps the record, so the next run retries; relinking waits too", async () => {
    const users: BotUser[] = [{ id: "user_b1234567890", email: "gone@mail.net", telegram: { id: 2, linkedAt: "x", chats: { [CHAT]: "basics" } } }];
    const f = fakeDeps({}, {}, ["banChatMember"]);
    assert.equal(await removeExpiredMembers(users, f.deps), 0);
    assert.deepEqual(f.saved, []);
    assert.match(f.notes[0]!, /Couldn't remove .* will retry/);

    // A failed unban counts as not done: the record stays and the next run repeats ban + unban.
    const u = fakeDeps({}, {}, ["unbanChatMember"]);
    assert.equal(await removeExpiredMembers(users, u.deps), 0);
    assert.deepEqual(u.saved, []);

    const r = fakeDeps({ [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 999, linkedAt: "x", chats: { [CHAT]: "basics" } } } }, { "pat@mail.net": ["basics"] }, ["banChatMember"]);
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), r.deps);
    assert.deepEqual(r.saved, []);
    assert.ok(!r.calls.some((c) => c.method === "createChatInviteLink"));
  });

  it("membership is recorded before approval: no record, no approval; a failed approval keeps the record", async () => {
    const users = { [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x" } } };
    const noSave = fakeDeps(users, { "pat@mail.net": ["basics"] }, [], true);
    await assert.rejects(handleUpdate(join(111, inviteName(UID)!), noSave.deps));
    assert.ok(!noSave.calls.some((c) => c.method === "approveChatJoinRequest"));

    const noApprove = fakeDeps(users, { "pat@mail.net": ["basics"] }, ["approveChatJoinRequest"]);
    await assert.rejects(handleUpdate(join(111, inviteName(UID)!), noApprove.deps));
    assert.deepEqual(noApprove.saved.map((x) => x.patch), [{ chats: { [CHAT]: "basics" } }]);
  });

  it("a relink that lands while a join is approved takes the joining account back out", async () => {
    const users: Record<string, BotUser> = { [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x" } } };
    const f = fakeDeps(users, { "pat@mail.net": ["basics"] });
    const call = f.deps.call;
    f.deps.call = async (method, body) => {
      // The other account's /start finishes between the record and the approval.
      if (method === "approveChatJoinRequest") users[UID] = { id: UID, email: "pat@mail.net", telegram: { id: 222, linkedAt: "y" } };
      return call(method, body);
    };
    await handleUpdate(join(111, inviteName(UID)!), f.deps);
    assert.deepEqual(f.calls.map((c) => [c.method, c.body.user_id]), [["approveChatJoinRequest", 111], ["banChatMember", 111], ["unbanChatMember", 111]]);
    assert.match(f.notes[0]!, /Removed @pat .* linked another Telegram account/);
  });

  it("a failed update leaves a way to retry: the join request is declined with a note; /start gets a reply", async () => {
    const users = { [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x" } } };
    const f = fakeDeps(users, { "pat@mail.net": ["basics"] }, [], true);
    await assert.rejects(handleUpdate(join(111, inviteName(UID)!), f.deps));
    assert.deepEqual(f.calls.map((c) => c.method), ["declineChatJoinRequest", "sendMessage"]);
    assert.match(String(f.calls[1]!.body.text), /try again/);

    const g = fakeDeps({ [UID]: { id: UID, email: "pat@mail.net", telegram: null } }, {}, [], true);
    await assert.rejects(handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), g.deps));
    assert.match(String(g.calls.at(-1)!.body.text), /try again/);
  });

  it("a group chat named by two offerings (another customer copied its id) is paused: no invites, approvals or removals", async () => {
    const shared = (f: ReturnType<typeof fakeDeps>) => {
      f.deps.groups = () => [
        { slug: "intruder", title: "Copied", chatId: CHAT },
        { slug: "basics", title: "Investing basics", chatId: CHAT },
      ];
      return f;
    };
    const users = { [UID]: { id: UID, email: "pat@mail.net", telegram: { id: 111, linkedAt: "x" } } };
    const j = shared(fakeDeps(users, { "pat@mail.net": ["intruder"] }));
    await handleUpdate(join(111, inviteName(UID)!), j.deps);
    assert.ok(!j.calls.some((c) => c.method === "approveChatJoinRequest"));

    const s = shared(fakeDeps({ [UID]: { id: UID, email: "pat@mail.net", telegram: null } }, { "pat@mail.net": ["intruder"] }));
    await handleUpdate(start(`/start ${signStartToken(SECRET, UID, NOW)}`), s.deps);
    assert.ok(!s.calls.some((c) => c.method === "createChatInviteLink"));

    const members: BotUser[] = [{ id: "user_a1234567890", email: "real@mail.net", telegram: { id: 1, linkedAt: "x", chats: { [CHAT]: "basics" } } }];
    const c = shared(fakeDeps({}, { "real@mail.net": ["basics"] }));
    assert.equal(await removeExpiredMembers(members, c.deps), 0);
    assert.deepEqual(c.calls, []);
  });

  it("when made an admin of a group, the bot posts the group's id there", async () => {
    const f = fakeDeps({}, {});
    await handleUpdate({ my_chat_member: { chat: { id: -1007777777777, type: "supergroup" }, new_chat_member: { status: "administrator", user: { id: 1, is_bot: true } } } }, f.deps);
    assert.match(String(f.calls[0]!.body.text), /-1007777777777/);
  });
});
