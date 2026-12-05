import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileAdminGuideMarkdown } from "../lib/mdx-lesson-compile";

const html = async (source: string) => renderToStaticMarkup(await compileAdminGuideMarkdown(source));

describe("team guide Markdown (compileAdminGuideMarkdown)", () => {
  it("renders tables, task lists, callouts and heading anchors", async () => {
    const out = await html(
      "## Работает\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- [ ] TODO\n- [x] Done\n\n:::warning[Тест]\nПесочница.\n:::\n"
    );
    expect(out).toContain("<table");
    expect(out.match(/type="checkbox"/g)).toHaveLength(2);
    expect(out).toContain("Песочница.");
    expect(out).toMatch(/<h2 id="[^"]+"/);
  });

  it("renders :::details blocks", async () => {
    const out = await html(":::details[Подробнее]\nСкрытый текст.\n:::\n");
    expect(out).toContain("<details");
    expect(out).toContain("Скрытый текст.");
  });

  it("doesn't run raw HTML, expressions or components", async () => {
    const out = await html('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n{1+1}\n\n<Quiz />\n');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("<img");
  });

});
