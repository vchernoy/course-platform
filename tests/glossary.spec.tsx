import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createGlossaryComponents } from "../components/mdx/Term";
import { findTerm, glossarySections, validateGlossaryContent } from "../lib/glossary";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";
import { remarkGlossaryTerms } from "../lib/mdx-glossary-auto";
import { serializeLessonMdxPreviewHtml } from "../lib/mdx-lesson-preview-serialize";

const glossary = validateGlossaryContent({
  terms: [
    { en: "exchange-traded fund", also: ["ETF"], ru: "биржевой фонд", note: "Торгуется на бирже как акция.", section: "Funds", lesson: "lesson-03" },
    { en: "stock", also: ["share"], ru: "акция", section: "Stocks" },
    { en: "equity", ru: "собственный капитал" },
    { en: "index fund", ru: "индексный фонд", section: "Funds" },
  ],
});

describe("course glossary", () => {
  it("validates glossary.yaml", () => {
    expect(glossary.terms[0]).toEqual({ en: "exchange-traded fund", also: ["ETF"], ru: "биржевой фонд", note: "Торгуется на бирже как акция.", section: "Funds", lesson: "lesson-03" });
    expect(validateGlossaryContent(null)).toEqual({ terms: [] });
    expect(() => validateGlossaryContent({ terms: [{ en: "x" }] })).toThrow(/ru is required/);
    expect(() => validateGlossaryContent({ terms: [{ ru: "x" }] })).toThrow(/en is required/);
    expect(() => validateGlossaryContent({ terms: [{ en: "ETF", ru: "a" }, { en: "fund", also: ["etf"], ru: "b" }] })).toThrow(/already used/);
    expect(() => validateGlossaryContent({ terms: [{ en: "a", ru: "b", lesson: "../x" }] })).toThrow(/lesson slug/);
    expect(() => validateGlossaryContent({ terms: "nope" })).toThrow(/list/);
    expect(validateGlossaryContent({ terms: [{ en: "term", ru: "срок", auto: false }] }).terms[0]!.auto).toBe(false);
    expect(() => validateGlossaryContent({ terms: [{ en: "a", ru: "b", auto: "no" }] })).toThrow(/auto/);
    expect(validateGlossaryContent({ terms: [{ en: "stock", also: ["share"], ru: "акция", auto: ["Stock"] }] }).terms[0]!.auto).toEqual(["Stock"]);
    expect(() => validateGlossaryContent({ terms: [{ en: "stock", ru: "акция", auto: ["bond"] }] })).toThrow(/one of this term's names/);
  });

  it("finds a term by any name, ignoring case and plurals", () => {
    expect(findTerm(glossary, "ETFs")?.en).toBe("exchange-traded fund");
    expect(findTerm(glossary, "Exchange-Traded  Fund")?.en).toBe("exchange-traded fund");
    expect(findTerm(glossary, "shares")?.en).toBe("stock");
    expect(findTerm(glossary, "bond")).toBeUndefined();
  });

  it("groups by section in order of appearance, file order inside; no-section terms first", () => {
    expect(glossarySections(glossary).map((s) => [s.section, s.terms.map((t) => t.en)])).toEqual([
      [null, ["equity"]],
      ["Funds", ["exchange-traded fund", "index fund"]],
      ["Stocks", ["stock"]],
    ]);
    expect(glossarySections(glossary, "funds").map((s) => s.section)).toEqual(["Funds"]);
  });

  it("<Term> opens a card with the Russian; <Glossary> lists the terms", () => {
    const { Term, Glossary } = createGlossaryComponents("demo", glossary);
    const html = renderToStaticMarkup(
      <p>
        Buy <Term>ETFs</Term> and <Term of="stock">equities</Term>, not <Term>bonds</Term>.
      </p>
    );
    expect(html).toMatch(/<button type="button" popovertarget="(term-[^"]+)" class="glossary-term" title="биржевой фонд"[^>]*>ETFs<\/button><span id="\1" popover="auto"/i);
    expect(html).toContain("exchange-traded fund, ETF");
    expect(html).toContain("Торгуется на бирже как акция.");
    expect(html).toContain('href="/offerings/demo/lesson-03"');
    expect(html).toContain('title="акция"');
    // Not in the glossary: plain text.
    expect(html).toContain('<span data-term-missing="">bonds</span>');
    const list = renderToStaticMarkup(<Glossary />);
    expect(list).toContain("<h2");
    expect(list.indexOf("exchange-traded fund")).toBeLessThan(list.indexOf("index fund"));
  });

  it("works in lessons; a course without glossary.yaml shows terms as plain text", async () => {
    const html = renderToStaticMarkup(
      await compileLessonMdxContent({ offeringSlug: "investing-basics-2026-05", source: "A <Term>stock</Term> here.\n\n<Glossary />", videos: {}, resources: {} })
    );
    expect(html).toContain('<span data-term-missing="">stock</span>');
  });

  it("renders in the admin HTML preview (no hooks)", async () => {
    const r = await serializeLessonMdxPreviewHtml({ offeringSlug: "investing-basics-2026-05", source: "A **<Term>stock</Term>** here.", videos: {}, resources: {} });
    expect(r).toEqual({ ok: true, html: expect.stringContaining("data-term-missing") });
  });
});

describe("glossary terms marked automatically", () => {
  const g = validateGlossaryContent({
    terms: [
      { en: "exchange-traded fund", also: ["ETF"], ru: "биржевой фонд" },
      { en: "stock exchange", also: ["exchange"], ru: "биржа" },
      { en: "bond", ru: "облигация" },
      { en: "stock", also: ["share"], ru: "акция", auto: ["stock"] },
      { en: "interest", ru: "процентный доход" },
      { en: "asset-backed security", also: ["ABS"], ru: "ценная бумага, обеспеченная активами" },
      { en: "term", ru: "срок обращения", auto: false },
      { en: "price–earnings ratio", also: ["P/E ratio", "P/E"], ru: "цена/прибыль" },
    ],
  });
  const render = async (source: string) => {
    const { compileMDX } = await import("next-mdx-remote/rsc");
    const { lessonRemarkPlugins } = await import("../lib/mdx-lesson-compile");
    const { remarkGlossaryTerms } = await import("../lib/mdx-glossary-auto");
    const { content } = await compileMDX({
      source,
      options: { mdxOptions: { remarkPlugins: [...lessonRemarkPlugins(), remarkGlossaryTerms(g)] as never } },
      components: {
        Term: ({ of, children }: { of?: string; children?: React.ReactNode }) => <mark data-of={of ?? ""}>{children}</mark>,
        Callout: ({ children }: { children?: React.ReactNode }) => <aside>{children}</aside>,
      },
    });
    return renderToStaticMarkup(content);
  };

  it("marks the first mention of each term only, in plural and any case", async () => {
    const html = await render("Buy ETFs. An ETF again. Exchange-Traded  Funds too.\n\nA Bond and bonds.");
    expect(html).toContain('<mark data-of="exchange-traded fund">ETFs</mark>');
    expect(html.match(/<mark/g)).toHaveLength(2);
    expect(html).toContain('<mark data-of="bond">Bond</mark>');
  });

  it("not inside hyphenated words; auto: [names] limits the names found", async () => {
    const html = await render("High-interest debt. Share of the result. Interest-bearing. Pay interest. Buy a stock.");
    expect(html.match(/data-of="interest"/g)).toHaveLength(1);
    expect(html).toContain('Pay <mark data-of="interest">interest</mark>');
    expect(html).not.toContain(">Share</mark>");
    expect(html).toContain('<mark data-of="stock">stock</mark>');
  });

  it("longest name wins; abbreviations only in capitals; auto: false and P/E", async () => {
    const html = await render("The exchange-traded fund trades on an exchange. Do abs count? ABS do. Long term. The P/E ratio is 20.");
    expect(html).toContain('<mark data-of="exchange-traded fund">exchange-traded fund</mark>');
    expect(html).toContain('<mark data-of="stock exchange">exchange</mark>');
    expect(html).not.toContain(">abs</mark>");
    expect(html).toContain('<mark data-of="asset-backed security">ABS</mark>');
    expect(await render("Some asset-backed securities.")).toContain('<mark data-of="asset-backed security">asset-backed securities</mark>');
    expect(await render("An ETF's holdings.")).toContain('<mark data-of="exchange-traded fund">ETF</mark>&#x27;s holdings');
    expect(html).not.toContain(">term</mark>");
    expect(html).toContain('<mark data-of="price–earnings ratio">P/E ratio</mark>');
  });

  it("skips headings, links, code, Russian notes and hand-marked terms; works in callouts and tables", async () => {
    const html = await render(
      [
        "## Bonds",
        "",
        "[ETF](https://example.com) and `ETF`.",
        "",
        ":::ru",
        "ETF по-русски",
        ":::",
        "",
        "<Term of=\"bond\">bonds</Term> here, bond there.",
        "",
        ":::tip",
        "An ETF in a tip.",
        ":::",
        "",
        "| A | B |",
        "| --- | --- |",
        "| ABS | x |",
      ].join("\n")
    );
    expect(html).toMatch(/<h2[^>]*>Bonds<\/h2>/);
    expect(html).toContain('<a href="https://example.com">ETF</a>');
    expect(html).toContain("<code>ETF</code>");
    expect(html).toContain("ETF по-русски");
    expect(html.match(/data-of="bond"/g)).toHaveLength(1);
    expect(html).toContain('<aside><p>An <mark data-of="exchange-traded fund">ETF</mark> in a tip.</p></aside>');
    expect(html).toContain('<td><mark data-of="asset-backed security">ABS</mark></td>');
  });

  it("a plural that stands for another term is marked as before, also once every other term is", () => {
    const g = validateGlossaryContent({ terms: [{ en: "security", ru: "ценная бумага" }, { en: "securities", ru: "ценные бумаги", auto: false }] });
    const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "A security. Two securities." }] }] };
    remarkGlossaryTerms(g)()(tree as never);
    const marked = (tree.children[0]!.children as { type: string; attributes?: { value: string }[] }[]).filter((n) => n.type === "mdxJsxTextElement");
    expect(marked.map((n) => n.attributes![0]!.value)).toEqual(["security", "securities"]);
  });

  it("a large glossary on a long lesson stays fast; names not starting with a letter are found too", () => {
    const big = validateGlossaryContent({
      terms: [
        ...Array.from({ length: 1998 }, (_, i) => ({ en: `word${i.toString(36)} alpha`, also: [`word${i.toString(36)}-x beta`], ru: "r" })),
        { en: "$100 rule", ru: "правило" },
        { en: "securities lending", ru: "кредитование ценными бумагами" },
      ],
    });
    let value = "";
    for (let i = 0; value.length < 128 * 1024; i++) value += `the quick brown fox and ${i % 5 === 0 ? `Word${(i % 1998).toString(36)} alpha` : "a bond"}, `;
    value += "The $100 rule. Securities  lending.";
    const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value }] }] };
    const started = performance.now();
    remarkGlossaryTerms(big)()(tree as never);
    expect(performance.now() - started).toBeLessThan(500);
    const marked = (tree.children[0]!.children as { type: string; children?: { value: string }[] }[]).filter((n) => n.type === "mdxJsxTextElement");
    expect(marked.map((n) => n.children![0]!.value).slice(-2)).toEqual(["$100 rule", "Securities  lending"]);
  });

  it("names with a character outside the BMP are found, like before", () => {
    const g = validateGlossaryContent({ terms: [{ en: "𝛽 coefficient", ru: "коэффициент бета" }] });
    const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "A 𝛽 coefficients table." }] }] };
    remarkGlossaryTerms(g)()(tree as never);
    const marked = (tree.children[0]!.children as { type: string; children?: { value: string }[] }[]).filter((n) => n.type === "mdxJsxTextElement");
    expect(marked.map((n) => n.children![0]!.value)).toEqual(["𝛽 coefficients"]);
  });

  it("a repeated name that doesn't start with a letter doesn't rescan the page each time", () => {
    const g = validateGlossaryContent({ terms: [{ en: "$100 rule", ru: "правило" }, { en: "bond", ru: "облигация" }] });
    const value = "$100 rule. ".repeat(4000) + "A bond.";
    const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value }] }] };
    const started = performance.now();
    remarkGlossaryTerms(g)()(tree as never);
    expect(performance.now() - started).toBeLessThan(300);
    const marked = (tree.children[0]!.children as { type: string; children?: { value: string }[] }[]).filter((n) => n.type === "mdxJsxTextElement");
    expect(marked.map((n) => n.children![0]!.value)).toEqual(["$100 rule", "bond"]);
  });
});
