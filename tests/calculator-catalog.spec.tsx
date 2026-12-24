import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSitePageMdx } from "../lib/mdx-site-compile";

const block = (name: string, id: string) => [
  '````active-md scenario="' + id + '"',
  "```calc", "input x = 10", "y = 2 * x", "```",
  "", ":::controls[" + name + "]", "::edit[Amount]{input=x}",
  "", "Result: :value[y]", "", "[Full article](/s/demo-site/about)", ":::", "````",
].join("\n");

describe("site calculator catalog", () => {
  it("adds the opt-in marker and preserves independent document wrappers and topic headings", async () => {
    const source = ["# Calculators", "Try these calculators.", "<CalculatorCatalog />", "## Finance",
      block("One", "catalog-one"), block("Two", "catalog-two"), "## Retirement",
      block("Three", "catalog-three")].join("\n\n");
    for (const preview of [false, true]) {
      const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source, preview }));
      expect(html).toContain('data-calculator-catalog="" hidden=""');
      expect(html).toContain('id="finance"');
      expect(html).toContain('id="retirement"');
      expect(html.match(/data-active-document-block=""/g)).toHaveLength(3);
      expect(html.match(/<fieldset class="active-controls">/g)).toHaveLength(3);
      expect(html.match(/href="\/s\/demo-site\/about"/g)).toHaveLength(3);
      if (!preview) {
        for (const id of ["one", "two", "three"]) expect(html).toContain('data-scenario-id="catalog-' + id + '"');
      } else {
        expect(html).not.toContain("data-active-persist");
      }
    }
  });

  it("does not opt ordinary articles into the wider layout", async () => {
    const html = renderToStaticMarkup(await compileSitePageMdx({
      siteSlug: "demo-site", source: "# Ordinary article\n\n" + block("Calculator", "standalone"),
    }));
    expect(html).not.toContain("data-calculator-catalog");
    expect(html).toContain('data-active-document-block=""');
  });
});
