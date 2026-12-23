import type { ActiveBlockPage, ActiveBlockPreview } from "@/lib/active-block-preview";
import { canAdminAccessOffering, canAdminAccessSite } from "@/lib/admin-auth";
import { sourceTooLarge } from "@/lib/active-render-core";
import { getCurrentUserEmail } from "@/lib/authz";
import type { ActiveSelection } from "@/lib/mdx-active-blocks";
import { findLessonMeta, loadOffering } from "@/lib/offerings";
import { renderPublicBundle, renderSiteDataset } from "@/lib/site-dataset";
import { listSitePageSlugs, loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

/** The request as it came from a browser, with text wherever text is expected; what isn't there is refused below. */
function asked(request: unknown): { page: ActiveBlockPage; source: string; selection: ActiveSelection } {
  const part = (value: unknown, name: string): unknown => (value && typeof value === "object" && Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined);
  const text = (value: unknown, name: string) => {
    const v = part(value, name);
    return typeof v === "string" ? v : "";
  };
  const page = part(request, "page");
  const selection = part(request, "selection");
  return {
    page: { collection: text(page, "collection") === "offerings" ? "offerings" : "sites", slug: text(page, "slug"), page: text(page, "page") },
    source: text(request, "source"),
    selection: { kind: text(selection, "kind") === "shared" ? "shared" : "data", name: text(selection, "name") },
  };
}

/**
 * One ```active-md block with `data="…"` or `shared="…"`, for the admin editor's preview as you type
 * (components/admin/LiveActivePreview.tsx): the same HTML, limits and messages as in the preview of
 * the whole page, for the same people (admin-preview-lesson-action.ts, admin-preview-site-action.ts).
 * Reads files, writes nothing. The browser asks for it through app/api/admin-active-preview.
 *
 * A refusal is an answer here, never forbidden(): that would replace the page, and with it text that
 * isn't saved, while its author is typing.
 */
export async function previewActiveBlock(request: unknown): Promise<ActiveBlockPreview> {
  const { page, source, selection } = asked(request);
  const { collection, slug, page: pageSlug } = page;
  const email = await getCurrentUserEmail();
  const allowed = collection === "offerings" ? canAdminAccessOffering(email, slug) : canAdminAccessSite(email, slug);
  if (!email || !allowed) {
    return { ok: false, refused: "Your account can’t preview this page now. Check in another tab that you’re signed in." };
  }

  const missing = { ok: false, refused: "The server doesn’t have this page any more." } as const;
  if (!isSafeSlug(slug) || (!isSafeSlug(pageSlug) && !(collection === "sites" && pageSlug === "index"))) return missing;
  try {
    if (collection === "offerings") {
      if (!findLessonMeta(loadOffering(slug), pageSlug)) return missing;
    } else {
      loadSite(slug);
      if (!listSitePageSlugs(slug).includes(pageSlug)) return missing;
    }
  } catch {
    return missing;
  }

  // Before any file is read.
  const tooLarge = sourceTooLarge(source);
  if (tooLarge) return tooLarge;
  // "no-store": half-typed versions would push readers' pages out of the render cache.
  if (selection.kind === "shared") return renderPublicBundle({ collection, slug }, source, selection.name, "no-store");
  // As the page itself says it (components/mdx/ActiveDocument.tsx).
  if (collection !== "sites") return { ok: false, error: "Site-local data requires a site page and cannot be combined with a library.", messages: [] };
  return renderSiteDataset(slug, source, selection.name, "no-store");
}
