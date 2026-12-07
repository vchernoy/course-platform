import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { renderActiveSource } from "@/lib/active-render";
import { ActiveDocumentClient } from "./ActiveDocumentClient";

function renderDocument(source: string, preview: boolean) {
  // Shared with the content check (lib/content-check.ts), so it reports exactly what the page shows.
  const rendered = renderActiveSource(source);
  if (!rendered.ok) return <aside role="alert" data-content-error="ActiveDocument">{rendered.error}</aside>;
  if (preview) return <section aria-label="Interactive document preview">
    <div className="active-document" dangerouslySetInnerHTML={{ __html: rendered.html }} />
  </section>;
  return <section aria-label="Interactive document"><ActiveDocumentClient html={rendered.html} persist /></section>;
}

export function createActiveDocument(offeringSlug: string, preview = false) {
  return function ActiveDocument({ source }: { source: string }) {
    let text: string;
    try {
      text = readActiveDocument(offeringSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this offering’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview);
  };
}

/** `<ActiveDocument source="../assets/x.md" />` on site pages: reads the site's own assets. */
export function createSiteActiveDocument(siteSlug: string, preview = false) {
  return function ActiveDocument({ source }: { source: string }) {
    let text: string;
    try {
      text = readSiteActiveDocument(siteSlug, source);
    } catch {
      return <aside role="alert" data-content-error="ActiveDocument">ActiveDocument could not load. Use an existing .md file under this site’s ../assets/ directory (maximum 128 KiB, no symlinks).</aside>;
    }
    return renderDocument(text, preview);
  };
}

export function createInlineActiveDocument(preview = false) {
  return function ActiveDocumentInline({ content }: { content: string }) {
    return renderDocument(content, preview);
  };
}
