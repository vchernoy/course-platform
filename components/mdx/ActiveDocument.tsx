import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { renderActiveSource } from "@/lib/active-render";
import { renderSiteBundle, renderSiteDataset } from "@/lib/site-dataset";
import { ActiveDocumentClient } from "./ActiveDocumentClient";

type Selection = { data?: string; shared?: string };

function renderDocument(source: string, preview: boolean, { data, shared }: Selection, siteSlug?: string) {
  // Shared with the content check (lib/content-check.ts), so it reports exactly what the page shows.
  if ((data !== undefined || shared !== undefined) && !siteSlug) {
    return <aside role="alert" data-content-error="ActiveDocument">Public datasets and libraries require a site page.</aside>;
  }
  const rendered = siteSlug && shared !== undefined ? renderSiteBundle(siteSlug, source, shared)
    : siteSlug && data !== undefined ? renderSiteDataset(siteSlug, source, data)
    : renderActiveSource(source);
  if (!rendered.ok) return <aside role="alert" data-content-error="ActiveDocument">{rendered.error}</aside>;
  if (preview) return <section aria-label="Interactive document preview">
    <div className="active-document" dangerouslySetInnerHTML={{ __html: rendered.html }} />
  </section>;
  return <section aria-label="Interactive document"><ActiveDocumentClient html={rendered.html} persist /></section>;
}

export function createActiveDocument(offeringSlug: string, preview = false) {
  return function ActiveDocument({ source, data, shared }: { source: string } & Selection) {
    let text: string;
    try {
      text = readActiveDocument(offeringSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this offering’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview, { data, shared });
  };
}

/** `<ActiveDocument source="../assets/x.md" />` on site pages: reads the site's own assets. */
export function createSiteActiveDocument(siteSlug: string, preview = false) {
  return function ActiveDocument({ source, data, shared }: { source: string } & Selection) {
    let text: string;
    try {
      text = readSiteActiveDocument(siteSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this site’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview, { data, shared }, siteSlug);
  };
}

export function createInlineActiveDocument(preview = false, siteSlug?: string) {
  return function ActiveDocumentInline({ content, data, shared }: { content: string } & Selection) {
    return renderDocument(content, preview, { data, shared }, siteSlug);
  };
}
