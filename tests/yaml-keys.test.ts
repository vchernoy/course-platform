/** Unknown keys in offering.yaml and site.yaml (#485): an error at every level, with the nearest known key. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import { validateOfferingContent } from "../lib/offerings";
import { validateSiteContent } from "../lib/sites";
import { nearestKey, refuseUnknownKeys, type KnownKeys } from "../lib/yaml-keys";

/** Every key that a course may have, at every level. */
const COURSE = `
title: T
format: course
description: D
startDate: 2027-06-01
endDate: 2027-08-01
visibility: public
draft: true
opensAt: 2027-05-01
published: true
coverImage: a.png
enrollment: { status: open, price: $10, amount: 10, currency: usd, waitlistUrl: https://example.com/wait, note: N }
access: { course: 3 months, recordings: 30 days, from: end }
salesPage: { site: shop, page: buy }
householdSeats: 2
liveReminders: true
opensBeforeLive: 1h
telegram: { chatId: "-1001234567890" }
help: { payment: [owner] }
messenger: m.me/SomePage
lessons:
  - slug: one
    title: One
    module: Part A
    description: D
    date: 2027-06-02
    draft: true
    opensAt: 2027-05-02
    video: rec-1
    live: { at: "2027-06-02T09:00:00-07:00", duration: 1h, topics: [X], zoom: { url: https://zoom.us/j/1, meetingId: "1", passcode: p } }
    pages:
      - { slug: intro, title: Intro, draft: true, opensAt: 2027-05-03 }
  - slug: two
    title: Two
    live: { at: "2027-06-09T09:00:00-07:00", zoom: { registration: true, meetingId: "81234567890" } }
    pages: [{ slug: more, title: More }]
`;
const MODULES = COURSE.replace("lessons:\n", "modules:\n").replaceAll("pages:", "lessons:");

/** Every key that a site may have, but for the settings of a page (tests/site-page-settings.test.ts). */
const SITE = `
title: T
visibility: private
draft: true
opensAt: 2027-05-01
sharedWith: [a@example.com]
access: members
language: ru
messenger: m.me/SomePage
mount: parent/ru
mountPages: { home: index }
mountTranslations: [ru-bonds]
redirects: { old: other/fees }
navigation: [{ title: Home, page: index }, { title: Fees, page: fees }]
articleNavigation: { index: index, pages: [fees], shareInputs: [fees], taxonomy: taxonomy.yaml }
pages: { fees: { draft: true } }
`;

type Kind = { file: string; text: string; read: (raw: unknown) => unknown };
const LESSONS: Kind = { file: "offering.yaml", text: COURSE, read: validateOfferingContent };
const SITES: Kind = { file: "site.yaml", text: SITE, read: validateSiteContent };

/** The file with one more key in the mapping at `path`. */
function withKey({ text, read }: Kind, path: (string | number)[], key: string, value: unknown = true) {
  const doc = yaml.parseDocument(text);
  doc.setIn([...path, key], value);
  return () => read(doc.toJS());
}

describe("known keys of offering.yaml and site.yaml", () => {
  it("files with every key are accepted, in both spellings of the lessons", () => {
    for (const text of [COURSE, MODULES]) validateOfferingContent(yaml.parse(text));
    validateOfferingContent(yaml.parse(COURSE.replace("amount: 10, currency: usd", "paymentUrl: https://example.com/pay")));
    validateSiteContent(yaml.parse(SITE));
  });

  it("an unknown key is an error at every level, with its place and the nearest known key", () => {
    const cases: [Kind, (string | number)[], string, string][] = [
      [LESSONS, [], "drafts", "drafts is not a course setting (did you mean draft?)"],
      [LESSONS, [], "visiblity", "visiblity is not a course setting (did you mean visibility?)"],
      [LESSONS, ["enrollment"], "ammount", "enrollment.ammount is not an enrollment setting (did you mean amount?)"],
      [LESSONS, ["access"], "recording", "access.recording is not an access setting (did you mean recordings?)"],
      [LESSONS, ["telegram"], "chatID", "telegram.chatID is not a telegram setting (did you mean chatId?)"],
      [LESSONS, ["lessons", 1], "drafts", "lessons[1].drafts is not a lesson setting (did you mean draft?)"],
      [LESSONS, ["lessons", 1], "opens_at", "lessons[1].opens_at is not a lesson setting (did you mean opensAt?)"],
      [LESSONS, ["lessons", 0, "pages", 0], "drafts", "lessons[0].pages[0].drafts is not a page setting (did you mean draft?)"],
      [LESSONS, ["lessons", 0, "pages", 0], "live", "lessons[0].pages[0].live is not a page setting (use slug, title, draft, opensAt)"],
      [LESSONS, ["lessons", 0, "live"], "duraton", "lessons[0].live.duraton is not a live session setting (did you mean duration?)"],
      [LESSONS, ["lessons", 0, "live"], "host", "lessons[0].live.host is not a live session setting (use at, duration, topics, zoom)"],
      [LESSONS, ["lessons", 0, "live", "zoom"], "password", "lessons[0].live.zoom has a key that is not a Zoom setting (use url, meetingId, passcode, registration)"],
      [LESSONS, ["lessons", 1, "live", "zoom"], "regstration", "lessons[1].live.zoom has a key that is not a Zoom setting (did you mean registration?)"],
      [{ ...LESSONS, text: MODULES }, ["modules", 0], "drafts", "modules[0].drafts is not a module setting (did you mean draft?)"],
      [{ ...LESSONS, text: MODULES }, ["modules", 0, "lessons", 0], "drafts", "modules[0].lessons[0].drafts is not a page setting (did you mean draft?)"],
      // The other spelling's key for the pages.
      [LESSONS, ["lessons", 0], "lessons", "lessons[0].lessons is not a lesson setting (use slug, title, module, description, date, draft, opensAt, live, video, pages)"],
      [SITES, [], "drafts", "drafts is not a site setting (did you mean draft?)"],
      [SITES, [], "shared_with", "shared_with is not a site setting (did you mean sharedWith?)"],
      [SITES, ["navigation", 1], "pages", "navigation[1].pages is not a navigation setting (did you mean page?)"],
      [SITES, ["navigation", 1], "draft", "navigation[1].draft is not a navigation setting (use title, page)"],
      [SITES, ["articleNavigation"], "shareInput", "articleNavigation.shareInput is not an articleNavigation setting (did you mean shareInputs?)"],
    ];
    for (const [kind, path, key, text] of cases) assert.throws(withKey(kind, path, key), { message: `${kind.file}: ${text}` });
  });

  it("levels with a check of their own refuse unknown keys too", () => {
    assert.throws(withKey(LESSONS, ["help"], "paymnt", ["owner"]), /^Error: offering\.yaml: help/);
    assert.throws(withKey(LESSONS, ["salesPage"], "pages"), /^Error: offering\.yaml: "salesPage" must be/);
    assert.throws(withKey(SITES, ["pages", "fees"], "drafts"), { message: /^site\.yaml: pages\.fees\.drafts is not a page setting \(use / });
    // The keys of these two are names that the author chooses.
    assert.doesNotThrow(withKey(SITES, ["mountPages"], "drafts", "about"));
    assert.doesNotThrow(withKey(SITES, ["redirects"], "drafts", "other/about"));
  });

  it("comes after every other check: a file that was refused before is refused with the same message", () => {
    const wrong = (text: string) => () => validateOfferingContent(yaml.parse(text));
    const unknown = `drafts: true\n${COURSE}`;
    assert.throws(wrong(unknown.replace("format: course", "format: talk")), /"format" must be/);
    assert.throws(wrong(unknown.replace("title: Two", "title: 2")), /lessons\[1\]\.title must be/);
    assert.throws(wrong(unknown.replace("recordings: 30 days", "recordings: soon")), /access\.recordings/);
    assert.throws(() => validateSiteContent(yaml.parse(`drafts: true\n${SITE.replace("draft: true }", "draft: 1 }")}`)), /pages\.fees\.draft must be true or false/);
    // Of the two new checks, a slug used twice is the second.
    const twice = COURSE.replace("slug: more", "slug: intro");
    assert.throws(wrong(`drafts: true\n${twice}`), /drafts is not a course setting/);
    assert.throws(wrong(twice), /lessons\[1\]\.pages\[0\]\.slug "intro" is already the slug of lessons\[0\]\.pages\[0\]/);
  });
});

describe("refuseUnknownKeys", () => {
  const known: KnownKeys = { name: "a shop", keys: { title: true, free: true, rows: { name: "a row", keys: { slug: true } } } };
  const error = (raw: unknown, text: string) => assert.throws(() => refuseUnknownKeys(raw, known, "shop.yaml"), { message: `shop.yaml: ${text}` });

  it("looks below known keys only, and below `true` not at all", () => {
    refuseUnknownKeys({ title: null, free: { anything: [{ goes: 1 }] }, rows: [{ slug: "a" }, null, "b"] }, known, "shop.yaml");
    refuseUnknownKeys({ rows: null }, known, "shop.yaml");
    error({ rows: [{ slug: "a" }, { slugs: "b" }] }, "rows[1].slugs is not a row setting (did you mean slug?)");
  });

  it("reports the first in the file's order", () => {
    error({ rows: [{ note: 1 }], colour: 1 }, "rows[0].note is not a row setting (use slug)");
    error({ colour: 1, rows: [{ note: 1 }] }, "colour is not a shop setting (use title, free, rows)");
  });

  it("names that every object has are keys like any other", () => {
    for (const key of ["constructor", "__proto__", "toString"]) {
      error(yaml.parse(`${key}: 1`), `${key} is not a shop setting (use title, free, rows)`);
    }
    error(yaml.parse("base: &b { title: T }\n<<: *b"), "base is not a shop setting (use title, free, rows)");
  });

  it("shows a key only if it is a word: another may hold an email address or a value", () => {
    for (const key of ["note", "my_note", "my-note", "заметка", "x".repeat(40), "<<"]) error({ [key]: 1 }, `${key} is not a shop setting (use title, free, rows)`);
    for (const key of ["<<x", "", "a\nb", "x1", "two words", "reader@example.com", "anna@school", "x".repeat(41)]) {
      error({ [key]: 1 }, "there is a key that is not a shop setting (use title, free, rows)");
      error({ rows: [{ [key]: 1 }] }, "rows[0] has a key that is not a row setting (use slug)");
    }
    error({ "title ": "T" }, "there is a key that is not a shop setting (did you mean title?)");
    error({ "title:T": 1 }, "there is a key that is not a shop setting (write title: and a space before the value)");
    error({ "titel=T": 1 }, "there is a key that is not a shop setting (did you mean title?)");
  });

  it("never shows a passcode that a missing space or colon made a part of the key", () => {
    const zoom = (setting: string) => () => validateOfferingContent(yaml.parse(COURSE.replace("registration: true, meetingId: \"81234567890\"", `url: https://zoom.us/j/1, ${setting}`)));
    const says = (advice: string) => ({ message: `offering.yaml: lessons[1].live.zoom has a key that is not a Zoom setting (${advice})` });
    for (const wrong of ["passcode:998877", "passcode=998877", "passcode 998877", "passcode :998877"]) {
      assert.throws(zoom(wrong), says("write passcode: and a space before the value"), wrong);
    }
    assert.throws(zoom("pascode:998877"), says("did you mean passcode?"));
    for (const wrong of ["password:998877", "pasword 998877", "passcode-998877", "passcode.998877", "Passcode 998877", "passcode: ab,s3cret"]) {
      assert.throws(zoom(wrong), says("use url, meetingId, passcode, registration"), wrong);
    }
    // Beside `zoom:` instead of in it.
    for (const wrong of ["passcode 998877", "passcode:998877", "pasword 998877", "passcode-998877"]) {
      const text = COURSE.replace('meetingId: "81234567890" }', `meetingId: "81234567890" }, ${wrong}`);
      assert.throws(() => validateOfferingContent(yaml.parse(text)), { message: "offering.yaml: lessons[1].live has a key that is not a live session setting (use at, duration, topics, zoom)" }, wrong);
    }
  });
});

describe("nearestKey", () => {
  const keys = ["draft", "date", "opensAt", "opensBeforeLive", "visibility", "live", "at", "url"];
  it("a typo, another case or separator, a plural", () => {
    for (const [typed, meant] of [
      ["drafts", "draft"], ["darft", "draft"], ["Draft", "draft"], ["dates", "date"], ["opens_at", "opensAt"], ["opens-at", "opensAt"], ["openAt", "opensAt"], ["OPENSAT", "opensAt"],
      ["openBeforeLive", "opensBeforeLive"], ["visiblity", "visibility"], ["visability", "visibility"], ["lives", "live"], ["urls", "url"],
    ] as const) assert.equal(nearestKey(typed, keys), meant, typed);
  });
  it("nothing when no key is close", () => {
    for (const typed of ["hidden", "note", "x", "", "price", "instructor"]) assert.equal(nearestKey(typed, keys), undefined, typed);
  });
});
