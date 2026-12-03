import type { OthersDraft } from "@/components/admin/OthersDraftsPanel";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import type { DraftRepository, DraftTarget } from "@/lib/drafts/types";
import { normalizeEmail } from "@/lib/students";

/** Other authors' drafts of one target, newest first; a draft is stale when the published file moved on. */
export async function othersDrafts(repo: DraftRepository, target: DraftTarget, authors: readonly string[], me: string, publishedSource: string): Promise<OthersDraft[]> {
  const current = hashPublishedMdxSource(publishedSource);
  const emails = [...new Set(authors.map(normalizeEmail))].filter((e) => e !== normalizeEmail(me));
  const found = await Promise.all(emails.map(async (author) => ({ author, draft: await repo.getDraft(target, author).catch(() => null) })));
  return found
    .flatMap(({ author, draft }) => (draft ? [{ author, updatedAt: draft.updatedAt, source: draft.source, sourceHash: hashPublishedMdxSource(draft.source), stale: draft.baseHash?.trim() !== current }] : []))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
