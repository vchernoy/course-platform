import { lessonLiveNoteSource, lessonLiveSession, moduleRecordingAssetId, type ViewerLessonHit } from "@/lib/lesson-access";
import { lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { videoAssetIdsInSource } from "@/lib/mdx-video-assets";
import { findLessonModule, loadLessonSource } from "@/lib/offerings";
import type { OfferingVideoMap } from "@/lib/offering-videos";
import type { PluggableList } from "unified";

/**
 * The videos.yaml asset ids the lesson page renders as players for this viewer right now, with the
 * route's own helpers (app/offerings/[offeringSlug]/[lessonSlug]/page.tsx):
 *
 * - `<VideoPlayer assetId="…">` in the lesson's MDX;
 * - the module's recording (`modules[].video`) on the module's first page;
 * - `<VideoPlayer assetId="…">` in live.mdx, while the live session leads the first page.
 *
 * The video-link renewal signs only these, so an open lesson can't be used to get links to videos
 * of pages that are still drafts or scheduled.
 */
export function lessonVideoAssetIds(offeringSlug: string, viewer: ViewerLessonHit, videos: OfferingVideoMap): Set<string> {
  const ids = new Set<string>();
  const { offering, lesson } = viewer;
  const recording = moduleRecordingAssetId(offering, lesson.slug, videos);
  if (recording) ids.add(recording);

  const sources: string[] = [];
  try {
    sources.push(loadLessonSource(offeringSlug, lesson.moduleSlug, lesson.slug));
  } catch {
    // The page is "not found" then.
  }
  const where = findLessonModule(offering, lesson.slug);
  if (where && lessonLiveSession(offeringSlug, offering, lesson.slug)) {
    const note = lessonLiveNoteSource(offeringSlug, where.module.slug);
    if (note) sources.push(note);
  }
  const plugins = [...lessonRemarkPlugins()] as PluggableList;
  for (const source of sources) {
    for (const id of videoAssetIdsInSource(prepareLessonMdxSource(source, offeringSlug), plugins)) ids.add(id);
  }
  return ids;
}
