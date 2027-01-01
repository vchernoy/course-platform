/**
 * What the draft editor asks the server about the lesson or the site page that is being edited, as one
 * set of requests: each has an action of its own for a lesson and for a site page. The browser's side.
 */
import { askActiveBlock, type ActiveBlockPage, type ActiveBlockPreview } from "@/lib/active-block-preview";
import { previewLessonMdxAction } from "@/lib/admin-preview-lesson-action";
import { previewSiteMdxAction } from "@/lib/admin-preview-site-action";
import type { DraftMutationResult, PublishSummaryResult, SeenTexts } from "@/lib/draft-action-result";
import { discardLessonDraftAction, publishLessonDraftLocally, saveLessonDraftAction, summarizeLessonDraftAction } from "@/lib/draft-lesson-actions";
import { discardSitePageDraftAction, publishSitePageDraftLocally, saveSitePageDraftAction, summarizeSitePageDraftAction } from "@/lib/draft-site-actions";
import type { ActiveSelection } from "@/lib/mdx-active-blocks";

export type DraftPage =
  | { variant: "lesson"; offeringSlug: string; lessonSlug: string }
  | { variant: "site"; siteSlug: string; pageSlug: string };

export type MdxPreviewResult =
  | { ok: true; html: string; highlightPython?: true }
  | { ok: false; error: string };

/** Each rejects when the server gives no answer. */
export type DraftPageClient = {
  /** `highlightPython`: with the colors of trusted code, on a site page. */
  preview(source: string, highlightPython: boolean): Promise<MdxPreviewResult>;
  /** One calculator of the text, while the author types. */
  previewBlock(source: string, selection: ActiveSelection): Promise<ActiveBlockPreview>;
  /** `seen`: what the text builds on; without it the text replaces whatever the server has. */
  save(source: string, seen?: SeenTexts): Promise<DraftMutationResult>;
  discard(): Promise<DraftMutationResult>;
  /** What publishing would change. `seenSourceHash`: the draft's text on this page. */
  summarize(seenSourceHash?: string): Promise<PublishSummaryResult>;
  /** `shown`: the texts of the summary; publishing refuses any other. */
  publish(shown?: { sourceHash?: string; publishedHash?: string }): Promise<DraftMutationResult>;
};

export function draftPageClient(page: DraftPage): DraftPageClient {
  return page.variant === "lesson" ? lessonClient(page.offeringSlug, page.lessonSlug) : sitePageClient(page.siteSlug, page.pageSlug);
}

function lessonClient(offering: string, lesson: string): DraftPageClient {
  const block: ActiveBlockPage = { collection: "offerings", slug: offering, page: lesson };
  return {
    preview: (source) => previewLessonMdxAction(offering, lesson, source),
    previewBlock: (source, selection) => askActiveBlock(block, source, selection),
    save: (source, seen) => saveLessonDraftAction(offering, lesson, source, seen),
    discard: () => discardLessonDraftAction(offering, lesson),
    summarize: (seenSourceHash) => summarizeLessonDraftAction(offering, lesson, undefined, seenSourceHash),
    publish: (shown) => publishLessonDraftLocally(offering, lesson, undefined, shown?.sourceHash, shown?.publishedHash),
  };
}

function sitePageClient(site: string, pageSlug: string): DraftPageClient {
  const block: ActiveBlockPage = { collection: "sites", slug: site, page: pageSlug };
  return {
    preview: (source, highlightPython) => previewSiteMdxAction(site, pageSlug, source, highlightPython),
    previewBlock: (source, selection) => askActiveBlock(block, source, selection),
    save: (source, seen) => saveSitePageDraftAction(site, pageSlug, source, seen),
    discard: () => discardSitePageDraftAction(site, pageSlug),
    summarize: (seenSourceHash) => summarizeSitePageDraftAction(site, pageSlug, undefined, seenSourceHash),
    publish: (shown) => publishSitePageDraftLocally(site, pageSlug, undefined, shown?.sourceHash, shown?.publishedHash),
  };
}
