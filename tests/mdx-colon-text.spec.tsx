import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent } from "@/lib/mdx-lesson-compile";

const render = async (source: string) =>
  renderToStaticMarkup(await compileLessonMdxContent({ offeringSlug: "c", videos: {}, resources: {}, source }));

describe("numbers with colons survive remark-directive", () => {
  it("keeps 60:40, 50:30:20 and 9:00 as text, in prose and in tables", async () => {
    const html = await render('A **60:40** portfolio; "50:30:20"; class at 9:00 AM, ratio 3:1.\n\n| Mix | Fund |\n|---|---|\n| about 60:40 | VBIAX |\n');
    expect(html).toContain("<strong>60:40</strong>");
    expect(html).toContain("50:30:20");
    expect(html).toContain("9:00 AM");
    expect(html).toContain("3:1.");
    expect(html).toContain("about 60:40");
    expect(html).not.toContain("<div></div>");
  });

  it("real directives still work", async () => {
    const html = await render("Stocks :ru[(акции)] here.");
    expect(html).toContain('lang="ru"');
    expect(html).toContain("(акции)");
  });
});
