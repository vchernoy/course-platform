import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";

const templateRoot = path.join(process.cwd(), "templates");

function mdxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? mdxFiles(p) : e.name.endsWith(".mdx") ? [p] : [];
  });
}

describe("course templates", () => {
  const files = mdxFiles(templateRoot);

  it("has lesson pages", () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });

  // Courses created with `npm run new-offering` start from these files, so each must compile through
  // the real lesson pipeline (HTML comments, for example, are not valid MDX).
  it.each(files.map((f) => [path.relative(templateRoot, f), f]))("%s compiles as a lesson", async (_rel, file) => {
    const source = fs.readFileSync(file, "utf8");
    const html = renderToStaticMarkup(
      await compileLessonMdxContent({ offeringSlug: "template-check", source, videos: {}, resources: {} })
    );
    expect(html.length).toBeGreaterThan(0);
    expect(html).not.toContain("Add more topic pages");
  });
});
