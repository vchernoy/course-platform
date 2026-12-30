import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileLessonMdxContent } from "@/lib/mdx-lesson-compile";
import { extractLessonTocItems } from "@/lib/mdx-lesson-toc";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";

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

  it.each([
    ["`x` is words[beg:end:step] here", "words[beg:end:step] here"],
    ["a key:value pair", "a key:value pair"],
    ["Правило:всегда так", "Правило:всегда так"],
    ["from:ru and lang:en", "from:ru and lang:en"],
    ["items[a:b[0]] and f(x):g", "items[a:b[0]] and f(x):g"],
    ['see :foo[x **y**]{a=1 b="q r"} end', "see :foo[x <strong>y</strong>]{a=1 b=&quot;q r&quot;} end"],
    ["see :foo[one a:b two] end", "see :foo[one a:b two] end"],
    ["see :foo[Stocks :ru[(акции)]] end", 'see :foo[Stocks <span class="ru-term" lang="ru">(акции)</span>] end'],
  ])("keeps a colon that no directive uses (#445): %s", async (source, shown) => {
    expect(await render(source)).toContain(shown);
    expect(renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source }))).toContain(shown);
  });

  it.each([
    ["![Ratio 60:40 key:value](/a.png)", "Ratio 60:40 key:value"],
    ['![Slice words[beg:end:step]](/a.png "A key:value title")', "Slice words[beg:end:step]"],
    ["![Mix **60:40** and `a:b`][mix]\n\n[mix]: /a.png", "Mix 60:40 and a:b"],
    ["![Mix 60:40][]\n\n[Mix 60:40]: /a.png", "Mix 60:40"],
    ["![Mix 60:40]\n\n[Mix 60:40]: /a.png", "Mix 60:40"],
    ["> ![Mix 60:40\n> at 9:00](/a.png)", "Mix 60:40\nat 9:00"],
    ["![Доля:всегда :foo[x a:b]{c=1}](/a.png)", "Доля:всегда :foo[x a:b]{c=1}"],
    ["![Акции :ru[(stocks)] 3:1](/a.png)", "Акции (stocks) 3:1"],
    ["![No colon](/a.png)", "No colon"],
  ])("keeps it in an image's alt text (#451): %s", async (source, alt) => {
    const altOf = (html: string) => /<img[^>]* alt="([^"]*)"/.exec(html)?.[1];
    expect(altOf(await render(`Text 1:2.\n\n${source}\n`))).toBe(alt);
    expect(altOf(renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source })))).toBe(alt);
  });

  it("keeps it in headings, and the table of contents has the same text and link", async () => {
    const source = "## Slices: words[beg:end:step]\n\nText.\n";
    const [item] = await extractLessonTocItems(source);
    expect(item!.text).toBe("Slices: words[beg:end:step]");
    const html = await render(source);
    expect(html).toContain("words[beg:end:step]");
    expect(html).toContain(`id="${item!.id}"`);
  });
});
