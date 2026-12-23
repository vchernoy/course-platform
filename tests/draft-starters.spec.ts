import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { checkLessonDraft, checkSitePageDraft } from "@/lib/drafts/publish-check";
import { starterInsertion, startersFor } from "@/lib/drafts/starters";
import { compileLessonMdxContent } from "@/lib/mdx-lesson-compile";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";

/** The pieces "Insert starter" puts into a draft (lib/drafts/starters.ts), and where they go. */
const offeringSlug = "investing-basics-2026-05";
const siteSlug = "demo-site";
const lesson = (source: string) => checkLessonDraft({ offeringSlug, title: "First steps", file: path.join("m", "l.mdx"), source, contentMayBeOlder: false });
const page = (source: string) => checkSitePageDraft({ siteSlug, pageSlug: "index", source, contentMayBeOlder: false });
const clean = { error: null, warnings: null };

describe("starters pass the content check without an error or a warning", () => {
  it.each(startersFor("lesson").map((s) => [s.id, s.body]))("lesson: %s", async (_id, body) => {
    expect(await lesson(body)).toMatchObject(clean);
    // The check uses the admin preview's placeholders: the lesson page itself shows no error box either.
    const html = renderToStaticMarkup(await compileLessonMdxContent({ offeringSlug, source: body, videos: {}, resources: {} }));
    expect(html).not.toContain("data-content-error");
  });

  it.each(startersFor("site").map((s) => [s.id, s.body]))("site page: %s", async (_id, body) => {
    expect(await page(body)).toMatchObject(clean);
    const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug, pageSlug: "index", source: body }));
    expect(html).not.toContain("data-content-error");
  });

  it("all of them, one after another in the middle of a page", async () => {
    for (const [variant, check] of [["lesson", lesson], ["site", page]] as const) {
      let text = "Intro.\n\nThe end.\n";
      for (const s of startersFor(variant)) {
        const { at, insert } = starterInsertion(text, 3, s.body);
        text = text.slice(0, at) + insert + text.slice(at);
      }
      expect(await check(text)).toMatchObject(clean);
    }
  });

  it("self-tests are offered for lessons only", () => {
    expect(startersFor("lesson").map((s) => s.id)).toContain("self-test");
    expect(startersFor("site").some((s) => s.body.includes("selftest"))).toBe(false);
  });
});

describe("starterInsertion", () => {
  const insertAt = (text: string, cursor: number) => {
    const { at, insert } = starterInsertion(text, cursor, "NEW\n");
    return text.slice(0, at) + insert + text.slice(at);
  };

  it("takes whole lines with blank lines around, and keeps every character that was there", () => {
    expect(insertAt("", 0)).toBe("NEW\n");
    expect(insertAt("One\n\nTwo\n", 0)).toBe("NEW\n\nOne\n\nTwo\n");
    // On the empty line.
    expect(insertAt("One\n\nTwo\n", 4)).toBe("One\n\nNEW\n\nTwo\n");
    // At the start of a line.
    expect(insertAt("One\n\nTwo\n", 5)).toBe("One\n\nNEW\n\nTwo\n");
    // Inside a line, and at its end: after that line.
    expect(insertAt("One\nTwo\n", 1)).toBe("One\n\nNEW\n\nTwo\n");
    expect(insertAt("One\n\nTwo\n", 1)).toBe("One\n\nNEW\n\nTwo\n");
    expect(insertAt("One\nTwo\n", 3)).toBe("One\n\nNEW\n\nTwo\n");
    // At the end of the text, with and without a line break.
    expect(insertAt("One", 3)).toBe("One\n\nNEW\n");
    expect(insertAt("One\n", 4)).toBe("One\n\nNEW\n");
  });
});
