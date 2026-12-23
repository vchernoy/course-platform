/** Target for a stored MDX draft (filesystem or blob backend). */
export type DraftTarget =
  | { kind: "offeringLesson"; parentSlug: string; pageOrLessonSlug: string }
  | { kind: "sitePage"; parentSlug: string; pageOrLessonSlug: string };

/** Body + metadata returned by {@link DraftRepository.getDraft}. */
export type DraftStored = {
  source: string;
  updatedAt: string;
  updatedBy: string;
  /** Missing on legacy Phase 3A drafts until re-saved (Phase 3B). */
  baseHash: string | null;
};

/** One draft plus its target (used by {@link DraftRepository.listDraftsForAdmin}). */
export type DraftRecord = DraftTarget & DraftStored;

/** "kept-newer": the stored draft isn't the version that was to be deleted, so it stays. */
export type DraftDeletion = "deleted" | "kept-newer";

export interface DraftRepository {
  /** `fresh`: the last saved version, for publishing; otherwise it may be some seconds old (Blob's cache). */
  getDraft(target: DraftTarget, adminEmail: string, opts?: { fresh?: boolean }): Promise<DraftStored | null>;
  /** New drafts record {@link hashPublishedMdxSource}(publishedSourceBody); existing drafts keep original baseHash. */
  saveDraft(target: DraftTarget, adminEmail: string, source: string, publishedSourceBody: string): Promise<void>;
  /**
   * With `onlySourceHash` ({@link hashPublishedMdxSource} of a draft's source): only while the stored
   * draft still has that source, so a version saved meanwhile stays.
   */
  deleteDraft(target: DraftTarget, adminEmail: string, onlySourceHash?: string): Promise<DraftDeletion>;
  listDraftsForAdmin(adminEmail: string): Promise<DraftRecord[]>;
}
