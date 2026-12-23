import type { DraftRepository, DraftStored, DraftTarget } from "@/lib/drafts/types";
import type { SeenTexts } from "@/lib/draft-action-result";
import { DRAFT_ELSEWHERE_MSG, PUBLISHED_ELSEWHERE_MSG } from "@/lib/drafts/publish-messages";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";

export type DraftStatus = {
  hasDraft: boolean;
  isStale: boolean;
  baseHash: string | null;
  currentHash: string;
  updatedAt: string | null;
  updatedBy: string | null;
};

/**
 * Read-only draft vs published comparison for admin UI.
 * Stale when published body hash differs from draft baseHash, or when draft lacks baseHash (legacy).
 */
export async function getDraftStatus(
  target: DraftTarget,
  adminEmail: string,
  currentPublishedSource: string,
  repo: DraftRepository
): Promise<DraftStatus> {
  return draftStatusOf(await repo.getDraft(target, adminEmail), currentPublishedSource);
}

/** The same for a draft that is already read, so its status and its text are of one version. */
export function draftStatusOf(draft: DraftStored | null, currentPublishedSource: string): DraftStatus {
  const currentHash = hashPublishedMdxSource(currentPublishedSource);
  if (!draft) {
    return {
      hasDraft: false,
      isStale: false,
      baseHash: null,
      currentHash,
      updatedAt: null,
      updatedBy: null,
    };
  }

  const baseHash = draft.baseHash;
  if (!baseHash) {
    return {
      hasDraft: true,
      isStale: true,
      baseHash: null,
      currentHash,
      updatedAt: draft.updatedAt,
      updatedBy: draft.updatedBy,
    };
  }

  const isStale = currentHash !== baseHash;
  return {
    hasDraft: true,
    isStale,
    baseHash,
    currentHash,
    updatedAt: draft.updatedAt,
    updatedBy: draft.updatedBy,
  };
}

/**
 * Why saving `source` would drop a text its author hasn't seen, or null. A draft someone saved
 * elsewhere would be overwritten. Without a draft the new one starts from the published file of
 * now, so publishing it would undo a version it doesn't include. `seen` comes from the browser and
 * is there to ask the author, not to keep anyone out.
 */
export function unseenText(draft: DraftStored | null, publishedSource: string, source: string, seen: SeenTexts): string | null {
  if (draft) {
    return draft.source === source || hashPublishedMdxSource(draft.source) === seen.sourceHash ? null : DRAFT_ELSEWHERE_MSG;
  }
  const published = hashPublishedMdxSource(publishedSource);
  // The first: the draft the text builds on is what was published.
  return published === seen.sourceHash || published === seen.publishedHash ? null : PUBLISHED_ELSEWHERE_MSG;
}
