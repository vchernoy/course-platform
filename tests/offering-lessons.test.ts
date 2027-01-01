import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { outlineKeys, parseLessons, refuseRepeatedSlugs } from "../lib/offering-lessons";

const page = (slug: string) => ({ slug, title: slug });
const AT = "2027-06-20T09:00:00-07:00";
/** One lesson in each spelling, with the same other fields. */
const both = (fields: object, pages: unknown = [page("p")]) =>
  [
    { top: "lessons", inner: "pages", o: { lessons: [{ slug: "l", title: "L", pages, ...fields }] } },
    { top: "modules", inner: "lessons", o: { modules: [{ slug: "l", title: "L", lessons: pages, ...fields }] } },
  ] as const;

describe("lessons and pages of offering.yaml", () => {
  it("both spellings give the same lessons", () => {
    const fields = { slug: " one ", title: " One ", date: new Date("2027-01-10"), description: " D ", video: " rec-1 ", module: " M ", live: { at: AT }, draft: true };
    const [a, b] = both(fields, [{ slug: " p ", title: " P ", opensAt: "2027-01-11" }, page("q")]).map(({ o }) => parseLessons(o));
    assert.deepEqual(a, b);
    assert.deepEqual(a![0]!.lessons, [{ slug: "p", title: "P", opensAt: "2027-01-11" }, page("q")]);
    assert.deepEqual(Object.keys(a![0]!), ["slug", "title", "lessons", "draft", "date", "description", "video", "group", "live"]);
    assert.deepEqual([a![0]!.slug, a![0]!.date, a![0]!.group], ["one", "2027-01-10", "M"]);
    assert.deepEqual(outlineKeys({ lessons: [] }), ["lessons", "pages"]);
    assert.deepEqual(outlineKeys({}), ["modules", "lessons"]);
  });

  it("names the keys of the file in every error", () => {
    const errors: [object, unknown, (top: string, inner: string) => string][] = [
      [{ slug: " " }, undefined, (top) => `${top}[0].slug must be a non-empty string`],
      [{ slug: "Bad Slug" }, undefined, (top) => `${top}[0].slug has invalid format: "Bad Slug"`],
      [{ title: 1 }, undefined, (top) => `${top}[0].title must be a non-empty string`],
      [{}, null, (top, inner) => `${top}[0].${inner} must be an array`],
      [{}, [], (top, inner) => `${top}[0].${inner} must contain at least one page`],
      [{}, [page("p"), null], (top, inner) => `${top}[0].${inner}[1] must be an object`],
      [{}, [page("../p")], (top, inner) => `${top}[0].${inner}[0].slug has invalid format: "../p"`],
      [{}, [{ slug: "p" }], (top, inner) => `${top}[0].${inner}[0].title must be a non-empty string`],
      [{}, [{ ...page("p"), draft: "yes" }], (top, inner) => `${top}[0].${inner}[0].draft must be true or false`],
      [{ draft: null }, undefined, (top) => `${top}[0].draft must be true or false`],
      [{ date: null }, undefined, (top) => `${top}[0].date must be a real date, YYYY-MM-DD`],
      [{ description: null }, undefined, (top) => `${top}[0].description must be a non-empty string`],
      [{ video: null }, undefined, (top) => `${top}[0].video must be an asset id from videos.yaml`],
      [{ module: null }, undefined, (top) => `${top}[0].module must be a non-empty string (a heading that groups lessons)`],
      [{ live: null }, undefined, (top) => `${top}[0].live must be a mapping`],
    ];
    for (const [fields, pages, text] of errors) {
      for (const { top, inner, o } of both(fields, pages === undefined ? [page("p")] : pages)) {
        assert.throws(() => parseLessons(o), { message: `offering.yaml: ${text(top, inner)}` });
      }
    }
  });

  it("the list itself: exactly one spelling, and not empty", () => {
    const error = (o: Record<string, unknown>, text: string) => assert.throws(() => parseLessons(o), { message: `offering.yaml: ${text}` });
    error({}, '"lessons" is required');
    // A key that is there counts, whatever its value.
    error({ lessons: undefined, modules: [] }, 'use either "lessons" (with "pages") or "modules" (with "lessons"), not both');
    error({ lessons: null }, '"lessons" must be an array');
    error({ modules: { slug: "a" } }, '"modules" must be an array');
    error({ lessons: [] }, '"lessons" must contain at least one lesson');
    error({ modules: [] }, '"modules" must contain at least one module');
    error({ lessons: [[]] }, "lessons[0].slug must be a non-empty string");
    error({ lessons: [{ slug: "l", title: "L", lessons: [page("p")] }] }, 'lessons[0] is missing "pages"');
  });

  it("a hole in a list is an error, not a lesson or page that is missing later", () => {
    const hole = (row: unknown) => Object.assign([row], { length: 2 });
    assert.throws(() => parseLessons({ lessons: hole({ slug: "a", title: "A", pages: [page("p")] }) }), { message: "offering.yaml: lessons[1] must be an object" });
    assert.throws(() => parseLessons({ lessons: [{ slug: "a", title: "A", pages: hole(page("p")) }] }), { message: "offering.yaml: lessons[0].pages[1] must be an object" });
  });

  it("reports the first problem: lesson by lesson, and a lesson's pages before its own other fields", () => {
    const wrongPage = { slug: "a", title: "A", draft: "yes", pages: [{ slug: "" }] };
    assert.throws(() => parseLessons({ lessons: [wrongPage, { slug: "" }], opensBeforeLive: "soon" }), /: lessons\[0\]\.pages\[0\]\.slug must be/);
    assert.throws(() => parseLessons({ lessons: [{ ...wrongPage, pages: [page("p")] }, { slug: "" }] }), /: lessons\[0\]\.draft must be/);
    assert.throws(() => parseLessons({ lessons: [{ slug: "a", title: "A", pages: [page("p")] }], opensBeforeLive: "soon" }), /"opensBeforeLive" must be like 1h, 30m or 0/);
  });

  it("opensBeforeLive opens a lesson that has a live session and no opensAt of its own", () => {
    const lesson = (fields: object) => ({ slug: "l", title: "L", pages: [page("p")], ...fields });
    const rows = [lesson({ live: { at: AT } }), lesson({ live: { at: AT }, opensAt: "2027-01-01" }), lesson({})];
    const opens = (opensBeforeLive: unknown) => parseLessons({ lessons: rows, opensBeforeLive }).map((m) => m.opensAt);
    assert.deepEqual(opens("1h30m"), ["2027-06-20T14:30:00.000Z", "2027-01-01", undefined]);
    assert.deepEqual(opens(0), ["2027-06-20T16:00:00.000Z", "2027-01-01", undefined]);
    assert.deepEqual(opens("0"), opens(0));
    assert.deepEqual(opens(undefined), [undefined, "2027-01-01", undefined]);
    for (const bad of [null, "", "soon", "13h", -5, true]) assert.throws(() => opens(bad), /"opensBeforeLive" must be like/, String(bad));
  });
});

describe("a slug used twice in one course", () => {
  const check = (lessons: [string, string[]][], spelling: "lessons" | "modules" = "lessons") => {
    const inner = spelling === "lessons" ? "pages" : "lessons";
    const o = { [spelling]: lessons.map(([slug, pages]) => ({ slug, title: slug, [inner]: pages.map(page) })) };
    refuseRepeatedSlugs(parseLessons(o), outlineKeys(o));
  };
  const error = (run: () => void, text: string) => assert.throws(run, { message: `offering.yaml: ${text}` });

  it("two lessons", () => {
    error(() => check([["a", ["p"]], ["b", ["q"]], [" a ", ["r"]]]), 'lessons[2].slug "a" is already the slug of lessons[0]; each lesson of a course needs its own');
    error(() => check([["a", ["p"]], ["a", ["q"]]], "modules"), 'modules[1].slug "a" is already the slug of modules[0]; each module of a course needs its own');
  });

  it("two pages, in one lesson or in two", () => {
    const rule = "each page of a course needs its own, whichever lesson it is in";
    error(() => check([["a", ["p", "q", "p"]]]), `lessons[0].pages[2].slug "p" is already the slug of lessons[0].pages[0]; ${rule}`);
    error(() => check([["a", ["o", "p"]], ["b", ["p"]]]), `lessons[1].pages[0].slug "p" is already the slug of lessons[0].pages[1]; ${rule}`);
    error(() => check([["a", ["p"]], ["b", ["p"]]], "modules"), `modules[1].lessons[0].slug "p" is already the slug of modules[0].lessons[0]; ${rule}`);
  });

  it("a lesson and a page may share one: they are looked up apart", () => {
    check([["a", ["a", "b"]], ["b", ["c"]]]);
    check([["constructor", ["tostring"]], ["valueof", ["constructor"]]]);
  });
});
