import type { PublishSummary } from "@/lib/drafts/publish-summary";

/**
 * `warnings`: what the content check noticed on a page it let through (lib/drafts/publish-check.ts).
 * `changed`: the draft or the published file isn't what the owner was shown, or what the author's
 * text builds on; look again.
 */
export type DraftMutationResult = { ok: true; message?: string; warnings?: string } | { ok: false; error: string; changed?: true };

/**
 * What the text in an editor builds on, for a save: the hash of the server's text it started from
 * (the draft, or the published file without one) and of the published file under that.
 */
export type SeenTexts = { sourceHash: string; publishedHash: string | null };

/** `ok: false`: publishing would be refused for the same reason. */
export type PublishSummaryResult = { ok: true; summary: PublishSummary } | { ok: false; error: string };
