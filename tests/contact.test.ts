import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { AdminsConfig } from "../lib/admins";
import {
  cleanContactEmail,
  cleanContactName,
  composeContactEmail,
  contactPath,
  contactStatusPath,
  contactId,
  EMAIL_DAILY_LIMIT,
  IP_DAILY_LIMIT,
  foldContactMessages,
  serializeContactMessage,
  siteRecipients,
  validateContactMessage,
  type ContactMessage,
} from "../lib/contact";
import { MAX_CONTACT_MESSAGE } from "../lib/contact-shared";
import { isStrictEmail, mailtoHref } from "../lib/email-address";
import { contactHashSecret, contactThrottle, contactThrottleSlots, ipBucket, releaseContactThrottle, type ThrottleStore } from "../lib/contact-throttle";
import { loadContactMessages } from "../lib/enrollment-records";
import { countFilesWithPrefix, writeContactMessage, writeContactStatus } from "../lib/enrollment-writer";
import { MAX_MESSAGE } from "../lib/questions";
import yaml from "yaml";

const AT = "2027-03-02T10:00:00.000Z";
const MSG: ContactMessage = {
  id: "20270302-0123456789ab-1",
  site: "promo",
  page: "index",
  offering: "course",
  name: "Pat <script>",
  email: "pat@example.com",
  verified: false,
  message: "When does it start?\nAnd how much is it?",
  at: AT,
};

function fakeRedis(failAfter = Infinity) {
  const counts = new Map<string, number>();
  let calls = 0;
  const store = {
    incr: async (k: string) => {
      if (++calls > failAfter) throw new Error("down");
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k)!;
    },
    decr: async (k: string) => {
      counts.set(k, (counts.get(k) ?? 0) - 1);
      return counts.get(k)!;
    },
    expire: async () => 1,
  } as unknown as ThrottleStore;
  return { store, counts };
}

describe("site contact messages (lib/contact.ts)", () => {
  it("stores under config/contact/<site>/<yyyy-mm>/, with no email in the path", () => {
    assert.equal(contactPath(MSG), "config/contact/promo/2027-03/20270302-0123456789ab-1.yaml");
    assert.equal(contactStatusPath({ site: "promo", id: MSG.id, at: AT }), `config/contact-status/promo/${MSG.id}/${Date.parse(AT)}.yaml`);
    assert.doesNotMatch(contactPath(MSG), /example/);
  });

  it("round-trips through YAML and rejects bad records", () => {
    assert.deepEqual(validateContactMessage(yaml.parse(serializeContactMessage(MSG))), MSG);
    assert.throws(() => validateContactMessage({ ...MSG, email: "nope" }));
    assert.throws(() => validateContactMessage({ ...MSG, site: "../x" }));
    assert.throws(() => validateContactMessage({ ...MSG, name: "a\nb" }));
    assert.throws(() => validateContactMessage({ ...MSG, message: "x".repeat(MAX_MESSAGE + 1) }));
    assert.throws(() => validateContactMessage({ ...MSG, verified: "yes" }));
  });

  it("the browser's limit matches the server's", () => {
    assert.equal(MAX_CONTACT_MESSAGE, MAX_MESSAGE);
  });

  it("cleans the name and email", () => {
    assert.deepEqual(cleanContactName("  Pat \n  Lee "), { name: "Pat Lee" });
    assert.deepEqual(cleanContactName(""), {});
    assert.deepEqual(cleanContactName("x".repeat(101)), { error: "long" });
    assert.deepEqual(cleanContactName("Pat\u202e Lee"), { name: "Pat Lee" });
    for (const none of ["\u3164", "\u202e\u200b", "pat@example.com"]) assert.deepEqual(cleanContactName(none), {});
    // Stored before: cleaned when read; an unusable name never costs the message.
    assert.equal(validateContactMessage({ ...MSG, name: "Pat\u202e Lee" }).name, "Pat Lee");
    assert.equal("name" in validateContactMessage({ ...MSG, name: "\u3164" }), false);
    assert.equal(cleanContactEmail(" a@example.com "), "a@example.com");
    assert.equal(cleanContactEmail("a@example.com, b@example.com"), null);
    assert.equal(cleanContactEmail("a@example.com\nBcc: b@example.com"), null);
  });

  it("only a strict single address passes, and mailto links are built encoded", () => {
    for (const ok of ["pat@example.com", "Pat.Lee+course@mail.example.co.uk", "a_b-c@example-1.com"]) assert.ok(isStrictEmail(ok), ok);
    for (const bad of [
      "pat@example.com?bcc=x%40evil.example.com",
      "pat@example.com?cc=x@evil.example.com",
      "pat@example.com?subject=hi",
      "pat@example.com&x",
      "pat%40example.com",
      "pat@example.com#x",
      "pat/x@example.com",
      "pat\\x@example.com",
      "pat@@example.com",
      "a@b@example.com",
      "pat'x@example.com",
      '"pat"@example.com',
      "pat x@example.com",
      "pat@example.com\nBcc: x@evil.example.com",
      ".pat@example.com",
      "pat..x@example.com",
      "pat@-example.com",
      "pat@example",
      `${"a".repeat(65)}@example.com`,
    ]) {
      assert.equal(isStrictEmail(bad), false, bad);
      assert.equal(cleanContactEmail(bad), null, bad);
    }
    assert.equal(mailtoHref("pat+x@example.com"), "mailto:pat%2Bx@example.com");
    assert.equal(mailtoHref("pat@example.com", { subject: "Re: a&b?c=d", body: "x y" }), "mailto:pat@example.com?subject=Re%3A%20a%26b%3Fc%3Dd&body=x%20y");
    assert.equal(mailtoHref("pat@example.com?bcc=x@evil.example.com"), null);
    assert.throws(() => validateContactMessage({ ...MSG, email: "pat@example.com?bcc=x@evil.example.com" }));
  });

  it("a typed address gets other ids than the same verified one", () => {
    assert.notEqual(contactId("pat@example.com", AT, 1, false), contactId("pat@example.com", AT, 1, true));
    assert.equal(contactId("Pat@Example.com", AT, 1, true), contactId("pat@example.com", AT, 1, true));
  });

  it("folds status events, newest message first", () => {
    const older = { ...MSG, id: "20270301-0123456789ab-1", at: "2027-03-01T10:00:00.000Z" };
    const folded = foldContactMessages([older, MSG], [{ id: older.id, site: "promo", status: "answered", at: AT, by: "owner@example.com" }]);
    assert.deepEqual(
      folded.map((m) => [m.id, m.status]),
      [
        [MSG.id, "new"],
        [older.id, "answered"],
      ]
    );
  });

  it("a site's team is its owners", () => {
    const admins: AdminsConfig = {
      admins: [
        { email: "Owner@Example.com", assignments: [{ role: "owner", scope: { type: "site", slug: "promo" } }] },
        { email: "editor@example.com", assignments: [{ role: "editor", scope: { type: "site", slug: "promo" } }] },
        { email: "other@example.com", assignments: [{ role: "owner", scope: { type: "site", slug: "other" } }] },
        { email: "platform@example.com", assignments: [{ role: "owner", scope: { type: "platform" } }] },
      ],
    };
    assert.deepEqual(siteRecipients(admins, "promo"), ["owner@example.com", "platform@example.com"]);
  });

  it("the team's email marks a typed address unverified and escapes HTML", () => {
    const mail = composeContactEmail(MSG, { siteTitle: "Promo", offeringTitle: "Investing", pageTitle: "Home", siteOrigin: "https://site.test" });
    assert.match(mail.subject, /^\[Investing\] Contact form: When does it start\?…$/);
    assert.match(mail.text, /typed by the visitor, not verified/);
    // About a course: its Questions page, where the course's team (its Help recipients) can open it.
    assert.ok(mail.text.includes(`https://site.test/admin/offerings/course/questions?show=all#c-${MSG.id}`));
    assert.doesNotMatch(mail.text, /admin\/sites/);
    assert.doesNotMatch(mail.html, /<script>/);
    // A name's characters can't reorder the lines around it or hide the note.
    const garbled = composeContactEmail({ ...MSG, name: "Pat\u202e\u2066 Lee" }, { siteTitle: "Promo", siteOrigin: "https://site.test" });
    for (const part of [garbled.text, garbled.html]) assert.doesNotMatch(part, /[\u202a-\u202e\u2066-\u2069]/);
    assert.ok(garbled.text.startsWith(`From: Pat Lee <${MSG.email}>\n`));
    assert.ok(composeContactEmail({ ...MSG, name: "\u3164" }, { siteTitle: "Promo", siteOrigin: "https://site.test" }).text.startsWith(`From: ${MSG.email}\n`));
    const signedIn = composeContactEmail({ ...MSG, verified: true, name: undefined }, { siteTitle: "Promo", siteOrigin: "https://site.test" });
    assert.match(signedIn.text, /Email: verified \(signed in\)/);
    assert.match(signedIn.subject, /^\[Promo\]/);
    const siteOnly = composeContactEmail({ ...MSG, offering: undefined }, { siteTitle: "Promo", siteOrigin: "https://site.test" });
    assert.ok(siteOnly.text.includes(`https://site.test/admin/sites/promo/messages?show=all#c-${MSG.id}`));
    assert.ok(siteOnly.html.includes(`href="https://site.test/admin/sites/promo/messages?show=all#c-${MSG.id}"`));
  });
});

describe("contact throttle (lib/contact-throttle.ts)", () => {
  const SECRET = "test-secret";
  const anon = { site: "promo", customer: "acme", ip: "203.0.113.7", email: "pat@example.com", verified: false };

  it("hashes keys with a server secret (REFERRAL_SECRET, else the Clerk key), never plain", () => {
    assert.equal(contactHashSecret({}), null);
    assert.match(contactHashSecret({ CLERK_SECRET_KEY: "sk_test_x" })!, /clerk:sk_test_x$/);
    assert.match(contactHashSecret({ CLERK_SECRET_KEY: "sk_test_x", REFERRAL_SECRET: "r" })!, /own:r$/);
    const a = contactThrottleSlots(anon, AT, "one").map((s) => s.key);
    const b = contactThrottleSlots(anon, AT, "two").map((s) => s.key);
    assert.notDeepEqual(a, b);
    for (const key of a) assert.doesNotMatch(key, /example|203\.0|pat/);
  });

  it("counts IPv4 addresses whole and IPv6 addresses by /64", () => {
    assert.equal(ipBucket("203.0.113.7"), "v4:203.0.113.7");
    assert.equal(ipBucket("::ffff:203.0.113.7"), "v4:203.0.113.7");
    assert.equal(ipBucket("2001:db8:1:2:aaaa::1"), ipBucket("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    assert.equal(ipBucket("2001:db8:1:2:aaaa::1"), "v6:2001:db8:1:2::/64");
    assert.equal(ipBucket("2001:0DB8:0001:0002::"), "v6:2001:db8:1:2::/64");
    assert.equal(ipBucket("2001:db8::1"), "v6:2001:db8:0:0::/64");
    assert.equal(ipBucket("::1:2:3:4:5:1.2.3.4"), "v6:0:1:2:3::/64");
    assert.notEqual(ipBucket("2001:db8:1:2::1"), ipBucket("2001:db8:1:3::1"));
    assert.equal(ipBucket(null), "unknown");
    assert.equal(ipBucket("garbage"), "unknown");
  });

  it("anonymous: per IP /64 and per email; a refused try takes nothing", async () => {
    const r = fakeRedis();
    for (let i = 0; i < IP_DAILY_LIMIT; i++) {
      assert.equal(await contactThrottle({ ...anon, ip: `2001:db8:1:2::${i + 1}`, email: `p${i}@example.com` }, AT, r.store, SECRET), "ok");
    }
    assert.equal(await contactThrottle({ ...anon, ip: "2001:db8:1:2:dead:beef::9", email: "new@example.com" }, AT, r.store, SECRET), "limit");
    const [customerKey] = contactThrottleSlots(anon, AT, SECRET);
    assert.equal(r.counts.get(customerKey!.key), IP_DAILY_LIMIT);
    for (let i = 0; i < EMAIL_DAILY_LIMIT; i++) assert.equal(await contactThrottle({ ...anon, ip: `198.51.100.${i}` }, AT, r.store, SECRET), "ok");
    assert.equal(await contactThrottle({ ...anon, ip: "198.51.100.200", email: "PAT@example.com" }, AT, r.store, SECRET), "limit");
  });

  it("signed-in visitors have their own allowance: anonymous use of their email doesn't lock them out", async () => {
    const r = fakeRedis();
    for (let i = 0; i < EMAIL_DAILY_LIMIT; i++) await contactThrottle({ ...anon, ip: `198.51.100.${i}` }, AT, r.store, SECRET);
    assert.equal(await contactThrottle({ ...anon, ip: "198.51.100.99" }, AT, r.store, SECRET), "limit");
    assert.equal(await contactThrottle({ ...anon, verified: true }, AT, r.store, SECRET), "ok");
    const keys = (v: boolean) => contactThrottleSlots({ ...anon, verified: v }, AT, SECRET).map((s) => s.key);
    assert.equal(keys(true).filter((k) => keys(false).includes(k)).length, 0);
  });

  it("a Redis error is 'error' and gives back what it took", async () => {
    const r = fakeRedis(1);
    assert.equal(await contactThrottle(anon, AT, r.store, SECRET), "error");
    assert.ok([...r.counts.values()].every((n) => n === 0));
  });

  it("release gives the slots back, never below zero", async () => {
    const r = fakeRedis();
    assert.equal(await contactThrottle(anon, AT, r.store, SECRET), "ok");
    await releaseContactThrottle(anon, AT, r.store, SECRET);
    await releaseContactThrottle(anon, AT, r.store, SECRET);
    assert.ok([...r.counts.values()].every((n) => n === 0));
  });
});

describe("contact messages are stored in the private users source, apart from Help questions", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contact-")));
    process.chdir(tmp);
    write(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
    fs.mkdirSync(path.join(tmp, "acme-users/config"), { recursive: true });
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it(`takes the first free id of the day and stops at ${EMAIL_DAILY_LIMIT} per email`, async () => {
    const base = { site: "promo", page: "index", offering: "course", email: "pat@example.com", verified: false, message: "Hello", at: AT };
    for (let n = 1; n <= EMAIL_DAILY_LIMIT; n++) assert.equal((await writeContactMessage("acme", base)).result, "created");
    assert.deepEqual(await writeContactMessage("acme", base), { result: "limit" });
    assert.equal((await writeContactMessage("acme", { ...base, offering: undefined, email: "sam@example.com" })).result, "created");

    const files = fs.readdirSync(path.join(tmp, "acme-users/config/contact/promo/2027-03"));
    assert.equal(files.length, EMAIL_DAILY_LIMIT + 1);
    assert.ok(files.every((f) => !/pat|sam|example/.test(f)));
    assert.ok(!fs.existsSync(path.join(tmp, "acme-users/config/questions")));

    const all = loadContactMessages("acme", { site: "promo" });
    assert.equal(all.length, EMAIL_DAILY_LIMIT + 1);
    assert.equal(loadContactMessages("acme", { offering: "course" }).length, EMAIL_DAILY_LIMIT);
    assert.deepEqual(loadContactMessages("acme", { site: "other" }), []);
    const first = all.find((m) => m.email === "sam@example.com")!;
    assert.equal(await writeContactStatus("acme", { id: first.id, site: "promo", status: "closed", at: "2027-03-04T10:00:00.000Z", by: "owner@example.com" }), "created");
    assert.equal(loadContactMessages("acme", { site: "promo" }).find((m) => m.id === first.id)!.status, "closed");

    // The stored daily cap counts today's files of each site's month folder (missing folders: 0).
    assert.equal(await countFilesWithPrefix("acme", ["config/contact/promo/2027-03", "config/contact/other/2027-03"], "20270302"), EMAIL_DAILY_LIMIT + 1);
    assert.equal(await countFilesWithPrefix("acme", ["config/contact/promo/2027-03"], "20270303"), 0);
    // A stored file with a loose address (hand-edited, or older) is skipped, not shown.
    fs.writeFileSync(
      path.join(tmp, "acme-users/config/contact/promo/2027-03/20270302-ffffffffffff-1.yaml"),
      yaml.stringify({ ...base, id: "20270302-ffffffffffff-1", email: "pat@example.com?bcc=x@evil.example.com" })
    );
    const silenced = console.error;
    console.error = () => undefined;
    try {
      assert.ok(loadContactMessages("acme", { site: "promo" }).every((m) => isStrictEmail(m.email)));
    } finally {
      console.error = silenced;
    }
    // The same email typed by a visitor doesn't use up the signed-in person's ids.
    assert.equal((await writeContactMessage("acme", { ...base, verified: true })).result, "created");
  });
});

describe("the stored daily cap reads a GitHub users source", () => {
  let tmp: string;
  const origCwd = process.cwd();
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contact-gh-")));
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        id: users\n        enrollments:\n          tokenEnv: USERS_WRITE_TOKEN\n"
    );
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const deps = (routes: Record<string, number | unknown[]>) => ({
    env: { USERS_WRITE_TOKEN: "t" },
    fetch: (async (url: string) => {
      const key = Object.keys(routes).find((k) => String(url).includes(k));
      const r = key === undefined ? 404 : routes[key]!;
      return typeof r === "number" ? new Response("{}", { status: r }) : new Response(JSON.stringify(r), { status: 200 });
    }) as typeof fetch,
  });

  it("counts today's files, 0 for a missing folder, null when a listing fails", async () => {
    const files = [
      { type: "file", name: "20270302-aaaaaaaaaaaa-1.yaml" },
      { type: "file", name: "20270302-bbbbbbbbbbbb-1.yaml" },
      { type: "file", name: "20270301-aaaaaaaaaaaa-1.yaml" },
    ];
    const dirs = ["config/contact/promo/2027-03", "config/contact/other/2027-03"];
    assert.equal(await countFilesWithPrefix("acme", dirs, "20270302", deps({ "contact/promo/2027-03": files })), 2);
    assert.equal(await countFilesWithPrefix("acme", dirs, "20270302", deps({ "contact/promo/2027-03": files, "contact/other/2027-03": 500 })), null);
    assert.equal(await countFilesWithPrefix("acme", dirs, "20270302", { ...deps({}), env: {} }), null);
  });
});
