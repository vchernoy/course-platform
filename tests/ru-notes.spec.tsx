import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";
import { compileSitePageMdx } from "../lib/mdx-site-compile";
import { hasRuNotes, RU_NOTES_BOOT_SCRIPT, RU_NOTES_KEY } from "../lib/ru-notes";

const source = [
  "**Compound interest** :ru[(сложный процент)] grows.",
  "",
  ":::ru",
  "Проще **говоря**: доход приносит доход.",
  ":::",
  "",
  ":::tip",
  "Still a tip",
  ":::",
].join("\n");

describe("Russian notes", () => {
  it("renders :ru[] and :::ru as hidden-by-default Russian elements in lessons", async () => {
    const html = renderToStaticMarkup(
      await compileLessonMdxContent({ offeringSlug: "investing-basics-2026-05", source, videos: {}, resources: {} })
    );
    expect(html).toContain('<span class="ru-term" lang="ru">(сложный процент)</span>');
    expect(html).toContain('<div class="ru-note" lang="ru"><p>Проще <strong>говоря</strong>: доход приносит доход.</p></div>');
    expect(html).toContain('data-callout="tip"');
  });

  it("works on site pages too", async () => {
    const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source }));
    expect(html).toContain('class="ru-term"');
    expect(html).toContain('class="ru-note"');
  });

  it("detects pages that use them (for the toggle)", () => {
    expect(hasRuNotes(source)).toBe(true);
    expect(hasRuNotes(":::ru\nТекст\n:::")).toBe(true);
    expect(hasRuNotes("Plain English with a :rust[x] directive and an email foo:ru")).toBe(false);
    expect(hasRuNotes("no notes")).toBe(false);
  });

  it("boot script only turns notes on for the saved value", () => {
    const run = (stored: string | null) => {
      const root = { dataset: {} as Record<string, string> };
      new Function("localStorage", "document", RU_NOTES_BOOT_SCRIPT)(
        { getItem: (k: string) => (k === RU_NOTES_KEY ? stored : null) },
        { documentElement: root }
      );
      return root.dataset.ruNotes;
    };
    expect(run("on")).toBe("on");
    expect(run(null)).toBeUndefined();
    expect(run("<script>")).toBeUndefined();
  });
});
