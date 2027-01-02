"use server";

import type { PluggableList } from "unified";
import { canAdminMutateOffering, canAdminPublishOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import {
  LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE,
  isVercelDeployment,
  vercelFilesystemDraftMutationBlockedReason,
} from "@/lib/drafts/deployment-policy";
import { invalidateAssetIndex } from "@/lib/asset-index";
import { notLoadedText } from "@/lib/content-file-problem";
import { createDraftRepository, tryPublishLocalDraft } from "@/lib/drafts";
import { unseenText } from "@/lib/drafts/draft-status";
import { usableGitPublishTarget } from "@/lib/drafts/git-publish";
import { changedSinceShown, publishRefusal } from "@/lib/drafts/publish-local";
import { DRAFT_CHANGED_MSG, notAllowedMessage } from "@/lib/drafts/publish-messages";
import type { DraftMutationResult, PublishSummaryResult, SeenTexts } from "@/lib/draft-action-result";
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
  source: string,
  /** What the text builds on: without a match nothing is saved, so that the author is asked first. */
  seen?: SeenTexts
): Promise<DraftMutationResult> {
  const blocked = vercelFilesystemDraftMutationBlockedReason();
  if (blocked) return { ok: false, error: blocked };

  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, offeringSlug)) {
    return { ok: false, error: notAllowedMessage("edit") };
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
    if (seen) {
      const unseen = unseenText(await init.repo.getDraft(target, email, { fresh: true }), publishedSource, source, seen);
      if (unseen) return { ok: false, error: unseen, changed: true };
    }
    await init.repo.saveDraft(target, email, source, publishedSource);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }

  return { ok: true };
}

/**
 * Everything a publish of this lesson needs, or why it isn't possible. Publishing and its summary
 * both start here, so they look at the same files and refuse for the same reasons. The caller has
 * checked that `email` may publish here. `author`: the draft another admin of this item saved, so
 * editors hand their work to an owner (#7).
 */
async function loadPublish(email: string, offeringSlug: string, lessonSlug: string, author: string | undefined) {
  if (author !== undefined && typeof author !== "string") return { error: "Invalid author." };
  const from = author === undefined ? email : normalizeEmail(author);
  if (from !== email && !canAdminMutateOffering(from, offeringSlug)) {
    return { error: "That person can't edit drafts here." };
  }

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { error: "Invalid slug parameters." };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { error: notLoadedText("offerings", offeringSlug) };
  }

  const hit = findLessonMeta(offering, lessonSlug);
  if (!hit) {
    return { error: "Lesson not found in offering metadata." };
  }

  let publishedSource: string;
  try {
    publishedSource = loadLessonSource(offeringSlug, hit.moduleSlug, lessonSlug);
  } catch {
    return { error: "Lesson file missing on disk." };
  }

  const target: DraftTarget = {
    kind: "offeringLesson",
    parentSlug: offeringSlug,
    pageOrLessonSlug: lessonSlug,
  };

  const init = initDraftRepo();
  if (init.kind === "err") return { error: init.error };
  const { repo } = init;

  const publishedFilePath = getLessonFilePath(offeringSlug, hit.moduleSlug, lessonSlug);

  // A commit to the content repository when its source is set up for that; otherwise a direct
  // write, which only works off Vercel.
  const git = usableGitPublishTarget(publishedFilePath);
  if (!git.target && (git.reason || isVercelDeployment())) {
    return { error: git.reason ?? LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE };
  }

  return {
    draft: await repo.getDraft(target, from, { fresh: true }),
    deleteDraft: (draftHash: string) => repo.deleteDraft(target, from, draftHash),
    /** Someone else's draft. */
    others: from !== email,
    publishedSource,
    publishedFilePath,
    gitTarget: git.target,
    title: hit.title,
    file: `content/offerings/${offeringSlug}/${hit.moduleSlug}/${lessonSlug}.mdx`,
    // Loaded here, so saving never needs it and a check that fails to load doesn't stop a publish.
    check: async (source: string) =>
      (await import("@/lib/drafts/publish-check")).checkLessonDraft({
        offeringSlug,
        title: hit.title,
        file: `${hit.moduleSlug}/${lessonSlug}.mdx`,
        source,
        contentMayBeOlder: git.target !== null,
      }),
  };
}

/** What publishing the draft would change (lib/drafts/publish-summary.ts); writes nothing. */
export async function summarizeLessonDraftAction(
  offeringSlug: string,
  lessonSlug: string,
  author?: string,
  /** Hash of the draft text on the owner's page; another text comes with the summary. */
  seenSourceHash?: string
): Promise<PublishSummaryResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) {
    return { ok: false, error: notAllowedMessage("publish") };
  }
  const p = await loadPublish(email, offeringSlug, lessonSlug, author);
  if (p.error !== undefined) return { ok: false, error: p.error };
  const refused = publishRefusal(p.draft, p.publishedSource);
  if (refused !== null || !p.draft) return { ok: false, error: refused ?? "No draft to publish." };
  const { summarizePublish } = await import("@/lib/drafts/publish-summary");
  return {
    ok: true,
    summary: await summarizePublish({
      title: p.title,
      file: p.gitTarget?.repoPath ?? p.file,
      repo: p.gitTarget?.repo ?? null,
      published: p.publishedSource,
      draft: p.draft.source,
      remarkPlugins: [...(await import("@/lib/mdx-lesson-compile")).lessonRemarkPlugins()] as PluggableList,
      check: p.check,
      seenSourceHash,
    }),
  };
}

/**
 * Publish a draft: the owner's own, or (with `author`) another admin's. The hashes say which texts
 * the owner agreed to: nothing is published when the draft or the published file is another one now.
 */
export async function publishLessonDraftLocally(
  offeringSlug: string,
  lessonSlug: string,
  author?: string,
  /** The draft text the owner saw; always needed for another admin's draft. */
  expectedSourceHash?: string,
  /** The published text the summary compared it with. */
  expectedPublishedHash?: string
): Promise<DraftMutationResult> {
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) {
    return { ok: false, error: notAllowedMessage("publish") };
  }
  const p = await loadPublish(email, offeringSlug, lessonSlug, author);
  if (p.error !== undefined) return { ok: false, error: p.error };
  const { draft, publishedSource, publishedFilePath, gitTarget } = p;

  if (p.others && typeof expectedSourceHash !== "string") return { ok: false, error: DRAFT_CHANGED_MSG, changed: true };
  const changed = changedSinceShown(draft, publishedSource, { sourceHash: expectedSourceHash, publishedHash: expectedPublishedHash });
  if (changed) return { ok: false, error: changed, changed: true };

  const result = await tryPublishLocalDraft({
    draft,
    publishedSource,
    publishedFilePath,
    onDeleteDraft: p.deleteDraft,
    // No email in the commit message: repositories (and their history) may be shared.
    ...(gitTarget ? { git: { target: gitTarget, message: `Publish lesson ${offeringSlug}/${lessonSlug} from the admin` } } : {}),
    check: p.check,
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
    return { ok: false, error: notAllowedMessage("edit") };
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
