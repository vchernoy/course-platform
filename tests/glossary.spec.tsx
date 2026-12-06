import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createGlossaryComponents } from "../components/mdx/Term";
import { findTerm, glossarySections, validateGlossaryContent } from "../lib/glossary";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";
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
