import type { ReactNode } from "react";

/** The class ActiveDocumentClient looks for: a calculator in a closed card starts when the card is opened. */
export const CATALOG_CARD = "catalog-card";

/** The title of a document's `:::controls[Title]` group, as escaped HTML text without tags. */
export const catalogTitle = (html: string) => /<fieldset class="active-controls">\s*<legend>([^<]+)<\/legend>/.exec(html)?.[1];

/** One calculator of a page with `<CalculatorCatalog />`: a row with its title that opens, also without JavaScript. */
export function CatalogCard({ html, children }: { html: string; children: ReactNode }) {
  const title = catalogTitle(html);
  if (!title) return children;
  return <details className={CATALOG_CARD}><summary dangerouslySetInnerHTML={{ __html: title }} />{children}</details>;
}
