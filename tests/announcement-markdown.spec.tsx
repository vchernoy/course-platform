import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileAnnouncementMarkdown } from "@/lib/mdx-lesson-compile";

const opts = { offeringSlug: "c", videos: {}, resources: {} };

describe("announcement bodies are Markdown only", () => {
  it("renders Markdown, tables and Russian notes", async () => {
    const html = renderToStaticMarkup(
      await compileAnnouncementMarkdown({ ...opts, source: "Same time, **9:00 PT**. :ru[(в то же время)]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n" })
    );
    expect(html).toContain("<strong>9:00 PT</strong>");
    expect(html).toContain("ru-");
    expect(html).toContain("<table");
  });

  it("an undefined component or an expression can't break the page: it stays text", async () => {
    const html = renderToStaticMarkup(await compileAnnouncementMarkdown({ ...opts, source: "Hello <Missing /> and {1 + 1}" }));
    expect(html).toContain("Hello");
    expect(html).toContain("{1 + 1}");
    expect(html).not.toContain("<Missing");
  });
});
