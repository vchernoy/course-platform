import fs from "fs";
import path from "path";
import { allCollectionDirs, assertNoCrossSourceLink } from "@/lib/content-roots";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import { CONFLICT_MSG, DRAFT_CHANGED_MSG, PUBLISHED_CHANGED_MSG } from "@/lib/drafts/publish-messages";
import type { DraftDeletion, DraftStored } from "@/lib/drafts/types";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import type { PublishCheckResult } from "@/lib/drafts/publish-check";
import { GitPublishRefused, publishToGitHub, type GitPublishTarget } from "@/lib/drafts/git-publish";

export const GIT_PUBLISHED_MSG = "Published to the course repository. It goes live with the next deploy, in about 15 minutes.";
/**
 * A version saved while the publish ran stays with its old base hash, so it counts as stale once the
 * published one is live. It isn't rebased here: it may come from an editor opened before the version
 * just published, and would then silently undo it.
 */
export const NEWER_DRAFT_KEPT_MSG =
  "A newer version of this draft was saved meanwhile. It was kept and isn't published. Once the published version is live, the kept draft shows as out of date: its author can then copy its text, discard the draft, paste the text back and save it, and it can be published.";
export const GIT_CHANGED_MSG =
  "The file changed in the repository since this version of the site was built (another publish or a commit). Nothing was published. Reload after the next deploy (about 15 minutes) and publish again.";
export const GIT_FAILED_MSG = "Publishing to the course repository failed; nothing was changed. Try again in a minute.";
/** Added after a 422: often a branch that is gone or a rule of the repository, which trying again doesn't change. */
export const GIT_SETTINGS_HINT = "If it keeps failing, check the repository's settings on GitHub: the branch it publishes to, and the rules for that branch.";

export const CHECK_FAILED_MSG = "The content check could not run, so the page was published without it. Open the page once it is live to see that everything shows.";

/** Ensures resolved path is under `content/offerings` or `content/sites` of a content root. */
export function assertWritablePublishedMdxPath(filePath: string): void {
  const resolved = path.resolve(filePath);
  const inside = allCollectionDirs().some((dir) => {
    const rel = path.relative(path.resolve(dir), resolved);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  });
  // Also follow symlinks: the real target must stay in the same source.
  assertNoCrossSourceLink(resolved);
  if (!inside) {
    throw new Error("Refusing to write outside content/offerings or content/sites.");
  }
}

/** Why this draft can't replace the published file, or null: also asked before a summary is shown. */
export function publishRefusal(draft: DraftStored | null, publishedSource: string): string | null {
  if (!draft) return "No draft to publish.";
  const baseHash = draft.baseHash?.trim();
  if (!baseHash) return "Draft is missing base hash metadata. Save the draft again, then publish.";
  return hashPublishedMdxSource(publishedSource) === baseHash ? null : CONFLICT_MSG;
}

/** The texts the owner agreed to: hashes from the summary they confirmed (lib/drafts/publish-summary.ts). */
export type PublishExpectation = { sourceHash?: string; publishedHash?: string };

/** A draft or published file that is no longer what the owner saw. Both hashes come from the browser. */
export function changedSinceShown(draft: DraftStored | null, publishedSource: string, expected: PublishExpectation): string | null {
  if (draft && expected.sourceHash !== undefined && hashPublishedMdxSource(draft.source) !== expected.sourceHash) return DRAFT_CHANGED_MSG;
  if (expected.publishedHash !== undefined && hashPublishedMdxSource(publishedSource) !== expected.publishedHash) return PUBLISHED_CHANGED_MSG;
  return null;
}

/**
 * Server-side source of truth for local publish: reload draft + published source in the action,
 * then call this with those values. Never trust client-only stale flags.
 */
export async function tryPublishLocalDraft(params: {
  draft: DraftStored | null;
  publishedSource: string;
  publishedFilePath: string;
  /** Deletes the published draft, given the hash of its source: a newer save of it must stay. */
  onDeleteDraft: (publishedDraftHash: string) => void | Promise<DraftDeletion | void>;
  /** Publish as a commit to the content source's GitHub repository (lib/drafts/git-publish.ts). */
  git?: { target: GitPublishTarget; message: string };
  /** The content check of the draft (lib/drafts/publish-check.ts), run just before anything is written. */
  check?: (source: string) => Promise<Pick<PublishCheckResult, "error" | "warnings">>;
}): Promise<DraftMutationResult> {
  const { draft, publishedSource, publishedFilePath, onDeleteDraft, git, check } = params;

  const refused = publishRefusal(draft, publishedSource);
  if (refused !== null || !draft) return { ok: false, error: refused ?? "No draft to publish." };

  const draftHash = hashPublishedMdxSource(draft.source);
  let warnings: { warnings?: string } = {};
  if (check) {
    try {
      const checked = await check(draft.source);
      if (checked.error) return { ok: false, error: checked.error };
      if (checked.warnings) warnings = { warnings: checked.warnings };
    } catch (e) {
      // A check that breaks says nothing about the page: publish, and tell the author.
      console.error(`[publish] content check: ${e instanceof Error ? e.message : String(e)}`);
      warnings = { warnings: CHECK_FAILED_MSG };
    }
  }

  if (git) {
    try {
      assertWritablePublishedMdxPath(publishedFilePath);
      const result = await publishToGitHub(git.target, draft.source, publishedSource, git.message);
      if (result === "changed") return { ok: false, error: GIT_CHANGED_MSG };
    } catch (e) {
      // No token or response details: status codes only.
      console.error(`[publish] ${git.target.repo}: ${e instanceof Error ? e.message : String(e)}`);
      const refused = e instanceof GitPublishRefused && e.status === 422;
      return { ok: false, error: refused ? `${GIT_FAILED_MSG} ${GIT_SETTINGS_HINT}` : GIT_FAILED_MSG };
    }
    let kept = false;
    try {
      kept = (await onDeleteDraft(draftHash)) === "kept-newer";
    } catch {
      // Published; a leftover draft is harmless (it shows as published content once deployed).
    }
    return { ok: true, message: kept ? `${GIT_PUBLISHED_MSG}\n\n${NEWER_DRAFT_KEPT_MSG}` : GIT_PUBLISHED_MSG, ...warnings };
  }

  let kept = false;
  try {
    assertWritablePublishedMdxPath(publishedFilePath);
    fs.writeFileSync(publishedFilePath, draft.source, "utf8");
    kept = (await onDeleteDraft(draftHash)) === "kept-newer";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }

  return { ok: true, ...(kept ? { message: `Published locally: content MDX updated.\n\n${NEWER_DRAFT_KEPT_MSG}` } : {}), ...warnings };
}
