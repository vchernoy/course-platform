import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSitePageMdx } from "../lib/mdx-site-compile";
import { serializeSiteMdxPreviewHtml } from "../lib/mdx-site-preview-serialize";
import { approvedPythonSite } from "../lib/site-python-trust";
vi.mock("../lib/site-python-trust", () => ({ approvedPythonSite: vi.fn((slug: string) => slug === "approved-book") }));
const mark = 'data-active-highlight="python"';
const code = 'def greet(name):\n    # <script>alert(1)</script> {{x}} 😀\n    return name';
const fence = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;
const source = [fence("python", code), fence("py", "print(2)"), fence("python active", "print(3)"), fence("Python", "print(4)"), fence("js", "let x = 5"), fence("python", "x".repeat(193)), '<pre><code data-active-highlight="python" className="language-python">fake marker</code></pre>'].join("\n\n");
const compile = async (siteSlug: string, extra: Partial<Parameters<typeof compileSitePageMdx>[0]> = {}) => renderToStaticMarkup(await compileSitePageMdx({ siteSlug, source, highlightPython: true, ...extra }));
describe("static Python coloring in actual site MDX pipeline", () => {
  it.each(["en", "ru"] as const)("only marks explicit supported code on approved %s reader pages", async (language) => {
    const html = await compile("approved-book", { language });
    expect(html.match(new RegExp(mark, "g"))).toHaveLength(2);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; {{x}} 😀");
    expect(html).not.toContain("<script>");
    expect(html).toContain(language === "ru" ? "Лицензии подсветки Python" : "Python syntax highlighting notices");
    expect(html).not.toContain("active-code-keyword"); // SSR always literal text
    expect(html).not.toContain("worker.js");
    expect(html).toContain("fake marker");
  });
  it("requires host approval and explicit rendering opt-in, and does not add a component for no eligible code", async () => {
    for (const html of [await compile("other"), await compile("approved-book", { highlightPython: false }), await compile("approved-book", { source: fence("js", "x=1") })]) {
      expect(html).not.toContain(mark);
      expect(html).not.toContain("Python syntax highlighting notices");
    }
    expect(approvedPythonSite).toHaveBeenCalledWith("other");
  });
  it("counts a bounded pool across the page; does not mark nested ActiveMD islands", async () => {
    const blocks = Array.from({ length: 12 }, (_, i) => fence("python", `print(${i})`));
    blocks.push("````active-md\n" + fence("python", "print('island')") + "\n````");
    const html = await compile("approved-book", { source: blocks.join("\n\n") });
    expect(html.match(new RegExp(mark, "g"))).toHaveLength(12);
    expect(html).toContain("island");
  });
  it("marks a bounded viewport candidate pool including late ordinary fences; not all are colored eagerly", async () => {
    const many = Array.from({ length: 270 }, (_, i) => fence("python", `print(${i})`)).join("\n\n");
    const html = await compile("approved-book", { source: many });
    expect(html.match(new RegExp(mark, "g"))).toHaveLength(256);
    expect(html).toContain("print(269)"); // above discovery budget stays literal
    expect(html).not.toContain("active-code-keyword");
    expect((await compile("other", { source: many })).includes(mark)).toBe(false);
    const long = Array.from({ length: 10 }, () => "x".repeat(190)).join("\n");
    const byteBound = await compile("approved-book", { source: Array.from({ length: 70 }, () => fence("py", long)).join("\n\n") });
    expect(byteBound.match(new RegExp(mark, "g"))).toHaveLength(Math.floor(128 * 1024 / 1910));
  });
  it("admin preview has only static markup and marks only when requested and trusted", async () => {
    for (const [siteSlug, highlightPython] of [["other", true], ["approved-book", false], ["approved-book", true]] as const) {
      const result = await serializeSiteMdxPreviewHtml({ siteSlug, source, highlightPython });
      expect(result.ok).toBe(true);
      if (!result.ok) throw Error(result.error);
      const expected = siteSlug === "approved-book" && highlightPython;
      expect(result.html.includes(mark)).toBe(expected);
      expect(result.highlightPython === true).toBe(expected);
      expect(result.html).not.toContain("Python syntax highlighting notices");
      expect(result.html).not.toContain("active-code-keyword");
    }
  });
});
