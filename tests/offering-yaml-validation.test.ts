import { groupModules } from "../lib/module-groups";
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { validateOfferingContent } from "../lib/offerings";
import { RESERVED_PAGE_SLUGS } from "../lib/reserved-slugs";

describe("validateOfferingContent", () => {
  const minimalModules = [
    {
      slug: "module-1",
      title: "M",
      lessons: [{ slug: "lesson-1", title: "L" }],
    },
  ];

  it("accepts minimal valid offering", () => {
    const o = validateOfferingContent({
      title: "T",
      format: "course",
      modules: minimalModules,
    });
    assert.equal(o.title, "T");
    assert.equal(o.format, "course");
    assert.equal(o.modules[0]!.slug, "module-1");
  });

  it("salesPage: a site and a page (default index); anything else is refused", () => {
    const base = { title: "T", format: "course", modules: minimalModules };
    assert.deepEqual(validateOfferingContent({ ...base, salesPage: { site: "shop" } }).salesPage, { site: "shop", page: "index" });
    assert.deepEqual(validateOfferingContent({ ...base, salesPage: { site: "shop", page: "buy" } }).salesPage, { site: "shop", page: "buy" });
    assert.equal(validateOfferingContent(base).salesPage, undefined);
    for (const bad of ["shop", { page: "index" }, { site: "../x" }, { site: "shop", page: "a/b" }, { site: "shop", extra: 1 }, null]) {
      assert.throws(() => validateOfferingContent({ ...base, salesPage: bad }), /salesPage/, JSON.stringify(bad));
    }
  });

  it("accepts optional published and visibility", () => {
    const o = validateOfferingContent({
      title: "T",
      format: "webinar",
      published: true,
      visibility: "unlisted",
      modules: minimalModules,
    });
    assert.equal(o.published, true);
    assert.equal(o.visibility, "unlisted");
  });

  it("accepts optional coverImage string", () => {
    const o = validateOfferingContent({
      title: "T",
      format: "course",
      coverImage: "assets/cover.jpg",
      modules: minimalModules,
    });
    assert.equal(o.coverImage, "assets/cover.jpg");
  });

  it("rejects non-string coverImage", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          coverImage: 123,
          modules: minimalModules,
        }),
      /"coverImage" must be a string/
    );
  });

  it("rejects invalid format", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "podcast",
          modules: minimalModules,
        }),
      /"format" must be one of/
    );
  });

  it("rejects invalid visibility", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          visibility: "secret",
          modules: minimalModules,
        }),
      /"visibility" must be one of/
    );
  });

  it("rejects non-boolean published", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          published: "yes",
          modules: minimalModules,
        }),
      /"published" must be a boolean/
    );
  });

  it("rejects invalid module slug characters", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          modules: [
            {
              slug: "module_1",
              title: "M",
              lessons: [{ slug: "lesson-1", title: "L" }],
            },
          ],
        }),
      /modules\[0\]\.slug has invalid format/
    );
  });

  it("rejects invalid lesson slug", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          modules: [
            {
              slug: "module-1",
              title: "M",
              lessons: [{ slug: "Lesson 1", title: "L" }],
            },
          ],
        }),
      /lessons\[0\]\.slug has invalid format/
    );
  });

  it("rejects a page or lesson with an address that the course itself uses", () => {
    const course = (lesson: string, page: string) => () =>
      validateOfferingContent({ title: "T", format: "course", lessons: [{ slug: "first", title: "F", pages: [{ slug: "intro", title: "I" }] }, { slug: lesson, title: "L", pages: [{ slug: page, title: "P" }] }] });
    for (const page of ["help", "search", "calendar", "telegram", "live"]) {
      assert.throws(course("second", page), { message: `offering.yaml: lessons[1].pages[0].slug "${page}" is used by the course itself; choose another` });
    }
    for (const lesson of ["assets", "config"]) {
      assert.throws(course(lesson, "page"), { message: `offering.yaml: lessons[1].slug "${lesson}" is used by the course itself; choose another` });
    }
    // Each list is for its own kind: a lesson's slug isn't an address, and a page's isn't a folder of the course.
    for (const [lesson, page] of [["live", "assets"], ["help", "config"], ["lives", "helpful"]] as const) assert.doesNotThrow(course(lesson, page), lesson);
  });

  it("the reserved pages are all the addresses of a course next to its pages", () => {
    const routes = fs.readdirSync("app/offerings/[offeringSlug]", { withFileTypes: true }).filter((e) => e.isDirectory() && !/^[[(_@]/.test(e.name)).map((e) => e.name);
    assert.ok(routes.length > 2);
    assert.deepEqual([...RESERVED_PAGE_SLUGS].sort(), [...routes, "live"].sort());
  });

  it("rejects empty modules", () => {
    assert.throws(
      () =>
        validateOfferingContent({
          title: "T",
          format: "course",
          modules: [],
        }),
      /must contain at least one module/
    );
  });
});

describe("lessons/pages spelling and module headings", () => {
  const base = { title: "T", format: "course" };

  it("reads lessons → pages the same as modules → lessons, with an optional module heading", () => {
    const a = validateOfferingContent({
      ...base,
      lessons: [
        { slug: "l1", title: "Lesson 1", module: " Module 1 · Stocks ", pages: [{ slug: "p1", title: "Overview" }] },
        { slug: "l2", title: "Lesson 2", pages: [{ slug: "p2", title: "Overview", draft: true }] },
      ],
    });
    assert.equal(a.modules.length, 2);
    assert.equal(a.modules[0]!.group, "Module 1 · Stocks");
    assert.deepEqual(a.modules[0]!.lessons, [{ slug: "p1", title: "Overview" }]);
    assert.equal(a.modules[1]!.group, undefined);
    assert.equal(a.modules[1]!.lessons[0]!.draft, true);
    const b = validateOfferingContent({ ...base, modules: [{ slug: "l1", title: "Lesson 1", lessons: [{ slug: "p1", title: "Overview" }] }] });
    assert.deepEqual(b.modules[0]!.lessons, [{ slug: "p1", title: "Overview" }]);
  });

  it("names the keys the file uses in errors, and refuses mixing the two spellings", () => {
    assert.throws(() => validateOfferingContent({ ...base, lessons: [{ slug: "l1", title: "L", lessons: [] }] }), /lessons\[0\] is missing "pages"/);
    assert.throws(() => validateOfferingContent({ ...base, lessons: [{ slug: "l1", title: "L", pages: [{ slug: "p" }] }] }), /lessons\[0\]\.pages\[0\]\.title/);
    assert.throws(() => validateOfferingContent({ ...base, lessons: [], modules: [] }), /not both/);
    assert.throws(() => validateOfferingContent({ ...base, lessons: [{ slug: "l1", title: "L", module: "", pages: [{ slug: "p", title: "P" }] }] }), /module must be a non-empty string/);
    assert.throws(() => validateOfferingContent({ ...base }), /"lessons" is required/);
  });

  it("groups consecutive lessons with the same module heading", () => {
    const g = groupModules([{ slug: "1", group: "M1" }, { slug: "2", group: "M1" }, { slug: "3", group: "M2" }, { slug: "4" }, { slug: "5", group: "M1" }]);
    assert.deepEqual(
      g.map((x) => [x.group ?? null, x.modules.map((m) => m.slug)]),
      [["M1", ["1", "2"]], ["M2", ["3"]], [null, ["4"]], ["M1", ["5"]]]
    );
  });
});

describe("the fields of offering.yaml together", () => {
  const lessons = [{ slug: "l1", title: "L", pages: [{ slug: "p1", title: "P" }] }];

  it("reports the first problem, in a fixed order whatever the order in the file", () => {
    // Everything is wrong. Putting right what each error names brings up the next one.
    const o: Record<string, unknown> = {
      access: 1, help: 1, enrollment: 1, opensAt: 1, draft: 1, opensBeforeLive: "x", lessons: 1, modules: 1, coverImage: 1, visibility: 1, liveReminders: 1, messenger: 1,
      salesPage: 1, telegram: 1, householdSeats: 11, published: 1, endDate: 1, startDate: 1, description: 1, format: 1, title: 1,
    };
    const steps: [string, string, unknown][] = [
      ["title", '"title" is required and must be a non-empty string', "T"],
      ["format", '"format" must be one of: course | webinar | workshop | mini-course', "course"],
      ["description", '"description" must be a string when set', null],
      ["startDate", '"startDate" must be a string when set', null],
      ["endDate", '"endDate" must be a string when set', null],
      ["published", '"published" must be a boolean when set', true],
      ["householdSeats", '"householdSeats" must be a whole number from 0 to 10', 0],
      ["telegram", '"telegram" must be { chatId: -100… } (the group id the bot posts when it is made an admin)', { chatId: -1001234567890 }],
      ["salesPage", '"salesPage" must be { site: <site slug>, page: <page slug> } (page defaults to index)', { site: "shop" }],
      ["messenger", '"messenger" must be a Messenger link like m.me/YourPage or m.me/YourPage?ref=Support', "m.me/Page"],
      ["liveReminders", '"liveReminders" must be true or false', false],
      ["visibility", '"visibility" must be one of: private | public | unlisted', "public"],
      ["coverImage", '"coverImage" must be a string when set', ""],
      ["modules", 'use either "lessons" (with "pages") or "modules" (with "lessons"), not both', undefined],
      ["lessons", '"lessons" must be an array', lessons],
      ["opensBeforeLive", '"opensBeforeLive" must be like 1h, 30m or 0', "1h"],
      ["draft", "draft must be true or false", false],
      ["opensAt", "opensAt must be a date (YYYY-MM-DD) or a date-time with an offset (2027-01-10T09:00:00-08:00)", "2027-01-10"],
      ["enrollment", "enrollment must be a mapping", { status: "closed" }],
      ["help", "help must be a mapping of topic: [owner, editors, or emails]", null],
      ["access", "access must be a mapping, e.g. access: { course: 3 months }", {}],
    ];
    for (const [key, message, right] of steps) {
      assert.throws(() => validateOfferingContent(o), { message: `offering.yaml: ${message}` });
      if (right === undefined) delete o[key];
      else o[key] = right;
    }
    // What isn't set has no key; `published: false` and 0 seats say something, `liveReminders: false` doesn't.
    assert.deepEqual(Object.entries(validateOfferingContent({ ...o, published: false })), [
      ["title", "T"], ["format", "course"], ["modules", [{ slug: "l1", title: "L", lessons: [{ slug: "p1", title: "P" }] }]], ["published", false], ["householdSeats", 0], ["opensAt", "2027-01-10"],
      ["telegram", { chatId: "-1001234567890" }], ["salesPage", { site: "shop", page: "index" }], ["messenger", "https://m.me/Page"], ["visibility", "public"], ["enrollment", { status: "closed" }],
    ]);
  });

  it("keeps the keys of a course in one order", () => {
    const o = validateOfferingContent({
      access: { course: "1 year" }, help: { payment: "owner" }, enrollment: { status: "closed" }, coverImage: " a.png ", visibility: " unlisted ", messenger: "m.me/P", salesPage: { site: "shop" },
      telegram: { chatId: "-1001234567890" }, opensAt: "2027-01-10", draft: true, householdSeats: 2, liveReminders: true, published: true, endDate: "2027-03-01", startDate: " 2027-01-10 ", description: " D ",
      lessons, format: " webinar ", title: " T ",
    });
    assert.deepEqual(Object.keys(o), [
      "title", "format", "modules", "description", "startDate", "endDate", "published", "liveReminders", "householdSeats", "draft", "opensAt",
      "telegram", "salesPage", "messenger", "visibility", "coverImage", "enrollment", "help", "access",
    ]);
    assert.deepEqual([o.title, o.format, o.description, o.startDate, o.visibility, o.coverImage], ["T", "webinar", "D", "2027-01-10", "unlisted", "a.png"]);
  });

  it("refuses null where a field decides who gets in", () => {
    for (const key of ["visibility", "published", "draft", "opensAt", "telegram", "access", "enrollment", "householdSeats"]) {
      assert.throws(() => validateOfferingContent({ title: "T", format: "course", lessons, [key]: null }), new RegExp(key), key);
    }
  });
});
