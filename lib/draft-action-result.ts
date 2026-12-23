/** `warnings`: what the content check noticed on a page it let through (lib/drafts/publish-check.ts). */
export type DraftMutationResult = { ok: true; message?: string; warnings?: string } | { ok: false; error: string };
