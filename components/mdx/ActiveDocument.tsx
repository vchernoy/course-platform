import { createHash } from "node:crypto";
import type { ReactElement } from "react";
import { dependencies } from "../../package.json";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { renderActiveSource } from "@/lib/active-render";
import { renderPublicBundle, renderSiteDataset, type DocumentOwner } from "@/lib/site-dataset";
import { SCENARIO_ID } from "@/lib/active-scenario";
import { ActiveDocumentClient } from "./ActiveDocumentClient";
import { CatalogCard } from "./CatalogCard";

type Selection = { data?: string; shared?: string; scenario?: string; persist?: string };
type Language = "en" | "ru";

/** `catalog`: the page has a `<CalculatorCatalog />`, so the document is a card that opens. */
function renderDocument(source: string, preview: boolean, { data, shared, scenario, persist }: Selection, owner: DocumentOwner, language?: Language, catalog = false) {
  const localOptIn = persist === "opt-in";
  const memoryOnly = persist === "false" || localOptIn;
  if (persist !== undefined && (!memoryOnly || !scenario || !SCENARIO_ID.test(scenario) || owner.collection !== "sites")) {
    return <aside role="alert" data-content-error="ActiveDocument">Memory-only calculators require a named scenario on a site page and literal persist=&quot;false&quot; or persist=&quot;opt-in&quot;.</aside>;
  }
  // Shared with the content check (lib/content-check.ts), so it reports exactly what the page shows.
  if (data !== undefined && (owner.collection !== "sites" || shared !== undefined)) {
    return <aside role="alert" data-content-error="ActiveDocument">Site-local data requires a site page and cannot be combined with a library.</aside>;
  }
  const rendered = shared !== undefined ? renderPublicBundle(owner, source, shared)
    : data !== undefined ? renderSiteDataset(owner.slug, source, data)
    : renderActiveSource(source);
  if (!rendered.ok) return <aside role="alert" data-content-error="ActiveDocument">{rendered.error}</aside>;
  const card = (document: ReactElement) => catalog ? <CatalogCard html={rendered.html}>{document}</CatalogCard> : document;
  if (preview) return <section aria-label="Interactive document preview" data-active-document-block="">
    {card(<div className="active-document" dangerouslySetInnerHTML={{ __html: rendered.html }} />)}
  </section>;
  // The HTML includes the authored calculator, defaults, controls and any imported modules.
  // Keep this exact revision algorithm for v1 links. For named blocks it detects changes.
  // Lessons get none: without it a block has no links or named copies, whatever its scenario.
  const revision = owner.collection === "sites" ? createHash("sha256")
    .update(dependencies["@vchernoy/active-runtime"]).update(rendered.html).digest("hex").slice(0, 32) : undefined;
  const label = language === "ru" ? "Интерактивный документ" : "Interactive document";
  return <section aria-label={label} data-active-document-block="">{card(<ActiveDocumentClient html={rendered.html} revision={revision} scenario={scenario}
    carryOver={owner.collection === "offerings"} persist={!memoryOnly} memoryOnly={memoryOnly} localOptIn={localOptIn} language={language} />)}</section>;
}

export function createActiveDocument(offeringSlug: string, preview = false) {
  return function ActiveDocument({ source, data, shared, scenario, persist }: { source: string } & Selection) {
    let text: string;
    try {
      text = readActiveDocument(offeringSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this offering’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview, { data, shared, scenario, persist }, { collection: "offerings", slug: offeringSlug });
  };
}

/** `<ActiveDocument source="../assets/x.md" />` on site pages: reads the site's own assets. */
export function createSiteActiveDocument(siteSlug: string, preview = false, language?: Language, catalog = false) {
  return function ActiveDocument({ source, data, shared, scenario, persist }: { source: string } & Selection) {
    let text: string;
    try {
      text = readSiteActiveDocument(siteSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this site’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview, { data, shared, scenario, persist }, { collection: "sites", slug: siteSlug }, language, catalog);
  };
}

export function createInlineActiveDocument(owner: DocumentOwner, preview = false, language?: Language, catalog = false) {
  return function ActiveDocumentInline({ content, data, shared, scenario, persist }: { content: string } & Selection) {
    return renderDocument(content, preview, { data, shared, scenario, persist }, owner, language, catalog);
  };
}
