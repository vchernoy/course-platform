/** What the draft editor says about the status of a draft (lib/drafts/draft-status.ts). */
import type { DraftStatus } from "@/lib/drafts/draft-status";
import { CONFLICT_MSG } from "@/lib/drafts/publish-messages";

export function shortHash(hex: string): string {
  if (hex.length <= 12) return hex;
  return `${hex.slice(0, 8)}…${hex.slice(-4)}`;
}

/** The warning on a stale draft, or null. */
export function staleDraftWarning(status: DraftStatus): string | null {
  if (!status.hasDraft || !status.isStale) return null;
  return status.baseHash ? CONFLICT_MSG : "Draft predates base-hash metadata. Save the draft again before publishing.";
}

/** Why the draft can't be published, or null. `pageReason`: why nothing on this page can be, whatever the draft. */
export function publishBlockedReason(status: DraftStatus, pageReason: string | null): string | null {
  if (pageReason) return pageReason;
  if (status.hasDraft && status.isStale) return CONFLICT_MSG;
  return status.hasDraft && status.baseHash !== null ? null : "Save a draft with base hash before publishing.";
}
