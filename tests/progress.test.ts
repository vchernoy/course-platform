import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkDoneButton } from "../components/course/MarkDoneButton";
import { MAX_OFFERINGS, MAX_PAGES_PER_OFFERING, progressPatch, PROGRESS_BUDGET_BYTES, fullPatch, offeringProgress, pagePatch, parseProgress, storedBytes, toStored, withPage, withinBudget } from "../lib/progress";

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

  it("over the byte budget, marks of hidden pages stay as long as there is room", () => {
    const slug = (n: number) => `lesson-${String(n).padStart(3, "0")}-${"x".repeat(30)}`;
    const marks = (pages: string[]) => Object.fromEntries(pages.map((p) => [p, 1 as const]));
    const hidden = [slug(0), slug(1)];
    const open = Array.from({ length: 200 }, (_, i) => slug(i + 2));
    // Two courses that together leave no room: the older one goes, not the marks of hidden pages.
    const stored = { older: marks(open.slice(0, 80)), basics: marks([...hidden, "removed", ...open.slice(0, 60)]) };
    assert.ok(storedBytes(parseProgress(stored)) > PROGRESS_BUDGET_BYTES);
    const patch = progressPatch(stored, "basics", open[60]!, true, open, hidden);
    assert.equal(patch.older, null);
    assert.deepEqual(patch.basics, { ...marks([...open.slice(0, 61), ...hidden]), removed: null });
    // When dropping the hidden pages' marks makes enough room, the other course keeps its own.
    const size = (p: Record<string, unknown>) => storedBytes(parseProgress(p));
    let n = 0;
    while (size({ older: marks(open.slice(0, 60)), basics: marks(open.slice(0, n + 1)) }) <= PROGRESS_BUDGET_BYTES) n++;
    const tight = { older: marks(open.slice(0, 60)), basics: marks([...hidden, ...open.slice(0, n - 1)]) };
    const kept = withPage(parseProgress(tight), "basics", open[n - 1]!, true, open, hidden);
    assert.equal(kept.older!.length, 60);
    assert.deepEqual(kept.basics, open.slice(0, n));
    // One course that is over the budget alone: hidden pages' marks go first, the new one stays.
    const full = { basics: marks([...hidden, ...open]) };
    const count = Math.floor(PROGRESS_BUDGET_BYTES / Buffer.byteLength(JSON.stringify(slug(0)) + ":1,"));
    const next = withPage(parseProgress(full), "basics", open[count - 2]!, true, open.slice(0, count - 1), hidden);
    assert.ok(storedBytes(next) <= PROGRESS_BUDGET_BYTES);
    assert.ok(next.basics!.includes(open[count - 2]!));
    assert.ok(!next.basics!.includes(hidden[1]!));
  });

  it("a page in one offering too many is still saved (the oldest offering makes room)", () => {
    // Clerk's deep merge: null removes a key, objects merge, new keys go last.
    const apply = (stored: Record<string, Record<string, 1>>, patch: Record<string, Record<string, 1 | null> | null>) => {
      const out: Record<string, Record<string, 1 | null>> = structuredClone(stored);
      for (const [o, pages] of Object.entries(patch)) {
        if (pages === null) delete out[o];
        else {
          const merged = { ...(out[o] ?? {}), ...pages };
          for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
          out[o] = merged;
        }
      }
      return out;
    };
    const stored = Object.fromEntries(Array.from({ length: MAX_OFFERINGS }, (_, i) => [`course-${i}`, { intro: 1 as const }]));
    const after = parseProgress(apply(stored, progressPatch(stored, "new-course", "intro", true, ["intro"])));
    assert.deepEqual(after["new-course"], ["intro"]);
    assert.equal(Object.keys(after).length, MAX_OFFERINGS);
    assert.equal(after["course-0"], undefined);
    // An ordinary save stays a one-key patch.
    assert.deepEqual(progressPatch({ basics: { intro: 1 } }, "basics", "etfs", true, ["intro", "etfs"]), { basics: { etfs: 1 } });
    assert.deepEqual(progressPatch(stored, "course-3", "intro", false, ["intro"]), { "course-3": { intro: null } });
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
