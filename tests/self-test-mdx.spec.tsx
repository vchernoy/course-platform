import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent, compileLessonMdxContentForHtmlPreview } from "../lib/mdx-lesson-compile";

const params = (source: string) => ({ offeringSlug: "investing-basics-2026-05", source, videos: {}, resources: {} });
const block = "```selftest\ntitle: Check yourself\nquestions:\n  - question: 2 + 2?\n    answer: 4\n  - question: The sky is green.\n    answer: false\n```";

describe("```selftest in lessons", () => {
  it("renders the questions on the server", async () => {
    const html = renderToStaticMarkup(await compileLessonMdxContent(params(`## Practice\n\n${block}\n\nAfter.`)));
    expect(html).toContain("Check yourself");
    expect(html).toContain("2 questions");
    expect(html).toContain("The sky is green.");
    expect(html).toContain("Check answers");
    expect(html).toContain("After.");
    expect(html).not.toContain("```selftest");
  });
  it("shows authoring errors instead of failing the page", async () => {
    const html = renderToStaticMarkup(await compileLessonMdxContent(params("```selftest\nquestions:\n  - question: Q\n    choices: [a, b]\n    answer: c\n```")));
    expect(html).toContain("Self-test could not load:");
    expect(html).toContain("is not one of the choices");
  });
  it("uses a placeholder in admin preview", async () => {
    const html = renderToStaticMarkup(await compileLessonMdxContentForHtmlPreview(params(block)));
    expect(html).toContain("2 questions; not interactive in this admin preview");
  });
});
