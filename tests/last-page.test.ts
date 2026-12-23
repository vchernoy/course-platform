/** The last page opened per course (lib/last-page.ts, #294): stored data, the patch, and where "Continue" leads. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LAST_PAGES_BUDGET_BYTES, lastPageOf, lastPagePatch, parseLastPages, resumeLinks } from "../lib/last-page";
import { mergePatch } from "../lib/user-state";

const LESSONS = ["intro", "etfs", "bonds"].map((lessonSlug) => ({ lessonSlug }));

describe("last opened page", () => {
  it("reads only clean data, own keys only", () => {
    assert.deepEqual(parseLastPages(null), {});
    assert.deepEqual(parseLastPages(["intro"]), {});
    assert.deepEqual(parseLastPages({ basics: "intro", "Bad Slug": "a", other: "../x", third: 5, fourth: { a: 1 } }), { basics: "intro" });
    assert.equal(lastPageOf({}, "constructor"), undefined);
    assert.equal(lastPageOf(parseLastPages({ constructor: "intro" }), "constructor"), "intro");
  });

  it("patches one course; nothing to write when the page is stored already", () => {
    assert.deepEqual(lastPagePatch(undefined, "basics", "intro"), { basics: "intro" });
    assert.deepEqual(lastPagePatch({ basics: "intro", other: "a" }, "basics", "etfs"), { basics: "etfs" });
    assert.equal(lastPagePatch({ basics: "intro" }, "basics", "intro"), null);
  });

  it("stays within the byte budget: older courses go, the one just opened stays", () => {
    let stored: unknown;
    for (let i = 0; i < 40; i++) stored = mergePatch(stored, lastPagePatch(stored, `course-${i}-${"x".repeat(20)}`, "lesson-01-intro"));
    assert.ok(JSON.stringify(stored).length <= LAST_PAGES_BUDGET_BYTES);
    const kept = Object.keys(parseLastPages(stored));
    assert.ok(kept.length > 5);
    assert.ok(kept.at(-1)!.startsWith("course-39-"));
    assert.ok(!kept.some((k) => k.startsWith("course-0-")));
    // Even alone over the budget, the page just opened is kept.
    assert.deepEqual(lastPagePatch({ a: "b" }, "c", "d", 5), { c: "d", a: null });
  });

  it("Continue leads to the last page opened, else to the first page not done, else nowhere", () => {
    const links = (done: string[], last?: string) => {
      const r = resumeLinks(LESSONS, new Set(done), last);
      return [r.main?.lessonSlug, r.next?.lessonSlug];
    };
    assert.deepEqual(links([]), [undefined, undefined]);
    assert.deepEqual(links(["intro"]), ["etfs", undefined]);
    assert.deepEqual(links(["intro", "etfs", "bonds"]), [undefined, undefined]);
    assert.deepEqual(links([], "bonds"), ["bonds", undefined]);
    assert.deepEqual(links(["intro"], "bonds"), ["bonds", "etfs"]);
    assert.deepEqual(links(["intro"], "etfs"), ["etfs", undefined]);
    // The last page is done: it still opens, and the first page not done is offered next to it.
    assert.deepEqual(links(["intro"], "intro"), ["intro", "etfs"]);
    // A page this viewer can't open now (draft, not open yet, removed) is never offered.
    assert.deepEqual(links(["intro"], "removed-page"), ["etfs", undefined]);
    assert.deepEqual(links([], "removed-page"), [undefined, undefined]);
  });
});
