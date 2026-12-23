"use server";

import { forbidden } from "next/navigation";
import { canAdminMutateOffering, canAdminPublishOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import {
  LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE,
  isVercelDeployment,
  vercelFilesystemDraftMutationBlockedReason,
} from "@/lib/drafts/deployment-policy";
import { invalidateAssetIndex } from "@/lib/asset-index";
import { createDraftRepository, hashPublishedMdxSource, tryPublishLocalDraft } from "@/lib/drafts";
import { usableGitPublishTarget } from "@/lib/drafts/git-publish";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import type { DraftRepository, DraftTarget } from "@/lib/drafts/types";
import {
  findLessonMeta,
  getLessonFilePath,
  loadLessonSource,
  loadOffering,
} from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

type DraftRepoInit =
  | { kind: "ok"; repo: DraftRepository }
  | { kind: "err"; error: string };

function initDraftRepo(): DraftRepoInit {
  try {
    return { kind: "ok", repo: createDraftRepository() };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { kind: "err", error: msg };
  }
}

export async function saveLessonDraftAction(
  offeringSlug: string,
  lessonSlug: string,
  source: string
): Promise<DraftMutationResult> {
  const blocked = vercelFilesystemDraftMutationBlockedReason();
  if (blocked) return { ok: false, error: blocked };

  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, offeringSlug)) {
    forbidden();
  }

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { ok: false, error: "Invalid slug parameters." };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { ok: false, error: "Offering not found." };
  }

  const hit = findLessonMeta(offering, lessonSlug);
  if (!hit) {
    return { ok: false, error: "Lesson not found in offering metadata." };
  }

  let publishedSource: string;
  try {
    publishedSource = loadLessonSource(offeringSlug, hit.moduleSlug, lessonSlug);
  } catch {
    return { ok: false, error: "Lesson file missing on disk." };
  }

  const target: DraftTarget = {
    kind: "offeringLesson",
    parentSlug: offeringSlug,
    pageOrLessonSlug: lessonSlug,
  };

  const init = initDraftRepo();
  if (init.kind === "err") return { ok: false, error: init.error };

  try {
    await init.repo.saveDraft(target, email, source, publishedSource);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }

  return { ok: true };
}

/**
 * Publish a draft: the owner's own, or (with `author`) the draft another admin of this item saved,
 * so editors hand their work to an owner (#7).
 */
export async function publishLessonDraftLocally(
  offeringSlug: string,
  lessonSlug: string,
  author?: string,
  /** With `author`: hash of the draft source the owner reviewed; a newer save is not published. */
  expectedSourceHash?: string
): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) {
    forbidden();
  }
  if (author !== undefined && typeof author !== "string") return { ok: false, error: "Invalid author." };
  const from = author === undefined ? email : normalizeEmail(author);
  if (from !== email && !canAdminMutateOffering(from, offeringSlug)) {
    return { ok: false, error: "That person can't edit drafts here." };
  }

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { ok: false, error: "Invalid slug parameters." };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { ok: false, error: "Offering not found." };
  }

  const hit = findLessonMeta(offering, lessonSlug);
  if (!hit) {
    return { ok: false, error: "Lesson not found in offering metadata." };
  }

  let publishedSource: string;
  try {
    publishedSource = loadLessonSource(offeringSlug, hit.moduleSlug, lessonSlug);
  } catch {
    return { ok: false, error: "Lesson file missing on disk." };
  }

  const target: DraftTarget = {
    kind: "offeringLesson",
    parentSlug: offeringSlug,
    pageOrLessonSlug: lessonSlug,
  };

  const init = initDraftRepo();
  if (init.kind === "err") return { ok: false, error: init.error };
  const { repo } = init;

  const draft = await repo.getDraft(target, from);
  if (from !== email) {
    if (typeof expectedSourceHash !== "string" || !draft || hashPublishedMdxSource(draft.source) !== expectedSourceHash) {
      return { ok: false, error: "That draft changed since you opened this page. Reload to review the latest version." };
    }
  }
  const publishedFilePath = getLessonFilePath(offeringSlug, hit.moduleSlug, lessonSlug);

  // A commit to the content repository when its source is set up for that; otherwise a direct
  // write, which only works off Vercel.
  const git = usableGitPublishTarget(publishedFilePath);
  if (!git.target && (git.reason || isVercelDeployment())) {
    return { ok: false, error: git.reason ?? LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE };
  }

  const result = await tryPublishLocalDraft({
    draft,
    publishedSource,
    publishedFilePath,
    onDeleteDraft: (draftHash) => repo.deleteDraft(target, from, draftHash),
    // No email in the commit message: repositories (and their history) may be shared.
    ...(git.target ? { git: { target: git.target, message: `Publish lesson ${offeringSlug}/${lessonSlug} from the admin` } } : {}),
    // Loaded here, so saving never needs it and a check that fails to load doesn't stop a publish.
    check: async (source) =>
      (await import("@/lib/drafts/publish-check")).checkLessonDraft({
        offeringSlug,
        title: hit.title,
        file: `${hit.moduleSlug}/${lessonSlug}.mdx`,
        source,
        contentMayBeOlder: git.target !== null,
      }),
  });
  // A direct write changes what the page shows now: re-index its files on the next request.
  if (result.ok) invalidateAssetIndex("offerings", offeringSlug);
  return result;
}

export async function discardLessonDraftAction(
  offeringSlug: string,
  lessonSlug: string
): Promise<DraftMutationResult> {
  const blocked = vercelFilesystemDraftMutationBlockedReason();
  if (blocked) return { ok: false, error: blocked };

  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, offeringSlug)) {
    forbidden();
  }

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { ok: false, error: "Invalid slug parameters." };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { ok: false, error: "Offering not found." };
  }

  if (!findLessonMeta(offering, lessonSlug)) {
    return { ok: false, error: "Lesson not found in offering metadata." };
  }

  const target: DraftTarget = {
    kind: "offeringLesson",
    parentSlug: offeringSlug,
    pageOrLessonSlug: lessonSlug,
  };

  const init = initDraftRepo();
  if (init.kind === "err") return { ok: false, error: init.error };

  try {
    await init.repo.deleteDraft(target, email);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }

  return { ok: true };
}
