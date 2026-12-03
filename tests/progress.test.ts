import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkDoneButton } from "../components/course/MarkDoneButton";
import { MAX_PAGES_PER_OFFERING, PROGRESS_BUDGET_BYTES, fullPatch, offeringProgress, pagePatch, parseProgress, storedBytes, toStored, withPage, withinBudget } from "../lib/progress";

const PAGES = ["intro", "etfs", "bonds", "taxes"];

describe("student progress", () => {
  it("parses only clean data", () => {
    assert.deepEqual(parseProgress(null), {});
    assert.deepEqual(parseProgress(["x"]), {});
    assert.deepEqual(parseProgress({ basics: ["intro", "intro", "../x", 5, "etfs"], "Bad Slug": ["a"], empty: [], other: "x" }), { basics: ["intro", "etfs"] });
    const many = Array.from({ length: MAX_PAGES_PER_OFFERING + 20 }, (_, i) => `p${i}`);
    assert.equal(parseProgress({ basics: many }).basics!.length, MAX_PAGES_PER_OFFERING);
  });

  it("marks and unmarks pages, in course order, dropping pages that are gone", () => {
    let p = withPage({}, "basics", "bonds", true, PAGES);
    p = withPage(p, "basics", "intro", true, PAGES);
    assert.deepEqual(p, { basics: ["intro", "bonds"] });
    p = withPage({ basics: ["old-page", "intro"] }, "basics", "etfs", true, PAGES);
    assert.deepEqual(p.basics, ["intro", "etfs"]);
    assert.deepEqual(withPage(p, "basics", "nope", true, PAGES).basics, ["intro", "etfs"]);
    p = withPage(withPage(p, "basics", "intro", false, PAGES), "basics", "etfs", false, PAGES);
    assert.deepEqual(p, {});
    assert.deepEqual(withPage({ other: ["a"] }, "basics", "intro", true, PAGES), { other: ["a"], basics: ["intro"] });
  });

  it("keeps any slug the routes accept (up to 120 characters)", () => {
    const long = "a".repeat(120);
    assert.deepEqual(parseProgress(withPage({}, "basics", long, true, [long])), { basics: [long] });
    assert.deepEqual(parseProgress({ basics: ["a".repeat(121)] }), {});
  });

  it("stays under the Clerk byte budget: other offerings go first, then this one's latest pages", () => {
    const slugs = Array.from({ length: 300 }, (_, i) => `lesson-${String(i).padStart(3, "0")}-${"x".repeat(30)}`);
    let p: ReturnType<typeof withPage> = { older: ["a", "b"] };
    for (const s of slugs) p = withPage(p, "basics", s, true, slugs);
    assert.ok(Buffer.byteLength(JSON.stringify(p)) <= PROGRESS_BUDGET_BYTES);
    assert.equal(p.older, undefined);
    assert.equal(p.basics![0], slugs[0]);
    assert.deepEqual(withinBudget({ a: ["x"], b: ["y"] }, "b"), { a: ["x"], b: ["y"] });
    assert.deepEqual(withinBudget({ a: ["x".repeat(50)], b: ["y"] }, "b", 30), { b: ["y"] });
  });

  it("an offering slug like constructor or __proto__ never resolves to Object's members", () => {
    for (const slug of ["constructor", "tostring", "hasownproperty", "valueof"]) {
      assert.equal(offeringProgress({}, slug, PAGES).doneCount, 0);
      assert.deepEqual(withPage({}, slug, "intro", true, PAGES), { [slug]: ["intro"] });
    }
    assert.equal(offeringProgress({}, "constructor", PAGES).total, 4);
    assert.deepEqual(parseProgress(JSON.parse('{"__proto__": {"intro": 1}}')), {});
  });

  it("counts only pages the viewer can open", () => {
    const r = offeringProgress({ basics: ["intro", "bonds", "draft-page"] }, "basics", PAGES);
    assert.equal(r.doneCount, 2);
    assert.equal(r.total, 4);
    assert.ok(r.done.has("bonds"));
    assert.equal(offeringProgress({}, "basics", PAGES).doneCount, 0);
  });

  it("stores one key per page; a save sends only its page (Clerk deep-merges, so tabs don't race)", () => {
    assert.deepEqual(toStored({ basics: ["intro", "etfs"] }), { basics: { intro: 1, etfs: 1 } });
    assert.deepEqual(parseProgress({ basics: { intro: 1, etfs: 1, gone: null } }), { basics: ["intro", "etfs"] });
    assert.deepEqual(pagePatch("basics", "intro", true), { basics: { intro: 1 } });
    assert.deepEqual(pagePatch("basics", "intro", false), { basics: { intro: null } });
    // Two saves from two tabs, merged the way Clerk merges them, keep both pages.
    const merge = (a: Record<string, Record<string, 1 | null>>, b: Record<string, Record<string, 1 | null>>) => {
      const out: Record<string, Record<string, 1 | null>> = structuredClone(a);
      for (const [o, pages] of Object.entries(b)) out[o] = { ...(out[o] ?? {}), ...pages };
      return out;
    };
    assert.deepEqual(parseProgress(merge(merge({}, pagePatch("basics", "intro", true)), pagePatch("basics", "etfs", true))), { basics: ["intro", "etfs"] });
  });

  it("a full rewrite (budget trim) removes what's gone with null", () => {
    assert.deepEqual(fullPatch({ basics: { intro: 1, etfs: 1 }, gone: { x: 1 } }, { basics: ["intro"] }), { basics: { intro: 1, etfs: null }, gone: null });
    assert.deepEqual(fullPatch(undefined, {}), {});
    assert.ok(storedBytes({ basics: ["intro"] }) > 0);
  });

  it("the button toggles", () => {
    const todo = renderToStaticMarkup(createElement(MarkDoneButton, { offering: "basics", page: "intro", done: false }));
    assert.match(todo, /Mark as done/);
    assert.match(todo, /name="done" value="1"/);
    const done = renderToStaticMarkup(createElement(MarkDoneButton, { offering: "basics", page: "intro", done: true }));
    assert.match(done, /Mark as not done/);
    assert.match(done, /name="done" value="0"/);
  });
});
