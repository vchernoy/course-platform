"use server";

import type { ActiveBlockPage, ActiveBlockPreview } from "@/lib/active-block-preview";
import { canAdminAccessOffering, canAdminAccessSite } from "@/lib/admin-auth";
import { sourceTooLarge } from "@/lib/active-render-core";
import { getCurrentUserEmail } from "@/lib/authz";
import type { ActiveSelection } from "@/lib/mdx-active-blocks";
import { findLessonMeta, loadOffering } from "@/lib/offerings";
import { renderPublicBundle, renderSiteDataset } from "@/lib/site-dataset";
import { listSitePageSlugs, loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

/**
 * One ```active-md block with `data="…"` or `shared="…"`, for the admin editor's preview as you type
 * (components/admin/LiveActivePreview.tsx): the same HTML, limits and messages as in the preview of
 * the whole page, for the same people (admin-preview-lesson-action.ts, admin-preview-site-action.ts).
 * Reads files, writes nothing.
 *
 * A refusal is an answer here, never forbidden(): that would replace the page, and with it text that
 * isn't saved, while its author is typing.
 */
export async function previewActiveBlockAction(page: ActiveBlockPage, source: string, selection: ActiveSelection): Promise<ActiveBlockPreview> {
  const { slug, page: pageSlug } = page;
  const collection = page.collection === "offerings" ? "offerings" : "sites";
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
