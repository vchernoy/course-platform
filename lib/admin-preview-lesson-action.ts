"use server";

import { canAdminAccessOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { notLoadedText } from "@/lib/content-file-problem";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import type { LessonMdxPreviewSerialization } from "@/lib/mdx-lesson-preview-serialize";
import { serializeLessonMdxPreviewHtml } from "@/lib/mdx-lesson-preview-serialize";
import { loadOfferingRegistries } from "@/lib/offering-registries";
import { findLessonMeta, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";

export async function previewLessonMdxAction(
  offeringSlug: string,
  lessonSlug: string,
  mdx: string
): Promise<LessonMdxPreviewSerialization> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminAccessOffering(email, offeringSlug)) {
    return { ok: false, error: notAllowedMessage("preview") };
  }

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { ok: false, error: "Invalid slug parameters." };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { ok: false, error: notLoadedText("offerings", offeringSlug) };
  }

  if (!findLessonMeta(offering, lessonSlug)) {
    return { ok: false, error: "Lesson not found in offering metadata." };
  }

  // The page of the editor says what is wrong in a file that can't be read.
  const { videos, resources } = loadOfferingRegistries(offeringSlug);

  return serializeLessonMdxPreviewHtml({
    offeringSlug,
    source: mdx,
    videos: videos ?? {},
    resources: resources ?? {},
  });
}
