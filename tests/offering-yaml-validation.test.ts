import { groupModules } from "../lib/module-groups";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateOfferingContent } from "../lib/offerings";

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
