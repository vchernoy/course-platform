import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";
import { compileSitePageMdx } from "../lib/mdx-site-compile";

const source = [
  "| Term | Formula |",
  "| --- | ---: |",
  "| **P/E** | price ÷ EPS |",
  "",
  "Returns of ~5% to ~7% a year, ~~not~~ guaranteed.",
].join("\n");

describe("Markdown tables", () => {
  it("render as real tables inside a keyboard-scrollable region in lessons", async () => {
    const html = renderToStaticMarkup(
      await compileLessonMdxContent({ offeringSlug: "investing-basics-2026-05", source, videos: {}, resources: {} })
    );
    expect(html).toContain('<div class="table-scroll" role="region" aria-label="Table" tabindex="0"><table>');
    expect(html).toContain("<th>Term</th>");
    expect(html).toMatch(/<th (align="right"|style="text-align:right")>Formula<\/th>/);
    expect(html).toContain("<td><strong>P/E</strong></td>");
    expect(html).not.toContain("| Term |");
  });

  it("keep a single ~ as text (approximately) and ~~double~~ as strikethrough", async () => {
    const html = renderToStaticMarkup(
      await compileLessonMdxContent({ offeringSlug: "investing-basics-2026-05", source, videos: {}, resources: {} })
    );
    expect(html).toContain("Returns of ~5% to ~7% a year, <del>not</del> guaranteed.");
  });

  it("work on site pages too", async () => {
    const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source }));
    expect(html).toContain('class="table-scroll"');
    expect(html).toContain("<th>Term</th>");
  });
});
