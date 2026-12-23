import type { PublishSummary } from "@/lib/drafts/publish-summary";

/**
 * `warnings`: what the content check noticed on a page it let through (lib/drafts/publish-check.ts).
 * `changed`: the draft or the published file isn't what the owner was shown; look again.
 */
export type DraftMutationResult = { ok: true; message?: string; warnings?: string } | { ok: false; error: string; changed?: true };

/** `ok: false`: publishing would be refused for the same reason. */
export type PublishSummaryResult = { ok: true; summary: PublishSummary } | { ok: false; error: string };
