import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { serializeSiteMdxPreviewHtml } from "@/lib/mdx-site-preview-serialize";

const page = {
  siteSlug: "promo",
  source: `<Buttons>
  <Button href="#узнать-о-старте">Начать</Button>
  <Button href="/s/promo" secondary>More</Button>
  <Button href="http://example.com">Invalid</Button>
  <Button>Missing</Button>
</Buttons>

## Узнать о старте`,
};

it("applies themed button labels in the site preview and flags broken targets", async () => {
  const preview = await serializeSiteMdxPreviewHtml(page);
  if (!preview.ok) throw new Error(preview.error);
  const { html } = preview;
  expect(html).toMatch(/class="[^"]*lesson-mdx[^"]*site-mdx/);
  expect(html).toContain('id="узнать-о-старте"');
  expect(html).toContain('href="#узнать-о-старте" class="ap-button ap-button-primary');
  expect(html).toContain('href="/s/promo" class="ap-button ap-button-secondary');
  expect(html.match(/missing or invalid href/g)).toHaveLength(2);
  expect(html).not.toContain("http://example.com");
});

it("keeps invalid buttons as plain text on public pages", async () => {
  const html = renderToStaticMarkup(await compileSitePageMdx(page));
  expect(html).toContain("<span>Invalid</span>");
  expect(html).toContain("<span>Missing</span>");
  expect(html).not.toContain("missing or invalid href");
});
