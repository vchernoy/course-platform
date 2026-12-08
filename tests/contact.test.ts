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
  contactFormsInSource,
  contactPath,
  contactStatusPath,
  EMAIL_DAILY_LIMIT,
  foldContactMessages,
  serializeContactMessage,
  siteRecipients,
  validateContactMessage,
  type ContactMessage,
} from "../lib/contact";
import { MAX_CONTACT_MESSAGE } from "../lib/contact-shared";
import { contactThrottle, contactThrottleSlots, releaseContactThrottle, type ThrottleStore } from "../lib/contact-throttle";
import { loadContactMessages } from "../lib/enrollment-records";
import { writeContactMessage, writeContactStatus } from "../lib/enrollment-writer";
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
    assert.equal(cleanContactEmail(" a@example.com "), "a@example.com");
    assert.equal(cleanContactEmail("a@example.com, b@example.com"), null);
    assert.equal(cleanContactEmail("a@example.com\nBcc: b@example.com"), null);
  });

  it("finds the page's forms and their offering", () => {
    assert.deepEqual(contactFormsInSource("Hi\n\n<ContactForm />\n<ContactForm offering=\"course\" lang='ru' />"), [undefined, "course"]);
    assert.deepEqual(contactFormsInSource("<ContactFormX />"), []);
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
    assert.match(mail.text, /https:\/\/site\.test\/admin\/sites\/promo\/messages/);
    assert.doesNotMatch(mail.html, /<script>/);
    const signedIn = composeContactEmail({ ...MSG, verified: true, name: undefined }, { siteTitle: "Promo", siteOrigin: "https://site.test" });
    assert.match(signedIn.text, /Email: verified \(signed in\)/);
    assert.match(signedIn.subject, /^\[Promo\]/);
  });
});

describe("contact throttle (lib/contact-throttle.ts)", () => {
  it("no email or IP address in any key", () => {
    for (const { key } of contactThrottleSlots("promo", "203.0.113.7", "pat@example.com", AT)) {
      assert.doesNotMatch(key, /example|203\.0/);
    }
  });

  it("refuses past the per-email limit and takes nothing back from the other counters", async () => {
    const r = fakeRedis();
    for (let i = 0; i < EMAIL_DAILY_LIMIT; i++) assert.equal(await contactThrottle("promo", `198.51.100.${i}`, "pat@example.com", AT, r.store), "ok");
    assert.equal(await contactThrottle("promo", "198.51.100.200", "PAT@example.com", AT, r.store), "limit");
    const [siteKey] = contactThrottleSlots("promo", null, "x@example.com", AT);
    assert.equal(r.counts.get(siteKey!.key), EMAIL_DAILY_LIMIT);
  });

  it("a Redis error is 'error' and gives back what it took", async () => {
    const r = fakeRedis(1);
    assert.equal(await contactThrottle("promo", "203.0.113.7", "pat@example.com", AT, r.store), "error");
    assert.ok([...r.counts.values()].every((n) => n === 0));
  });

  it("release gives the slots back, never below zero", async () => {
    const r = fakeRedis();
    assert.equal(await contactThrottle("promo", "203.0.113.7", "pat@example.com", AT, r.store), "ok");
    await releaseContactThrottle("promo", "203.0.113.7", "pat@example.com", AT, r.store);
    await releaseContactThrottle("promo", "203.0.113.7", "pat@example.com", AT, r.store);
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
  });
});
