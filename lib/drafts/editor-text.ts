/**
 * Which text the draft editor holds: the author's, or the server's after the page was refreshed.
 * Pure; components/admin/draft-editor/useDraftText.ts keeps the state.
 */
import type { DraftStatus } from "@/lib/drafts/draft-status";

/** A text the server has (the draft, or the published file without one), and the published text (its hash) under it. */
export type ServerText = { source: string; publishedHash: string | null };

/** The text in the editor, and the server's text that it builds on. */
export type EditorText = { text: string; builtOn: ServerText };

export function serverText(source: string, status: DraftStatus): ServerText {
  return { source, publishedHash: status.hasDraft ? status.baseHash : status.currentHash };
}

/**
 * Changes with every save, publish and discard of a draft, here or in another tab, and when the published file changes.
 * It stays the same after a discard without a draft, so `drop()` in useDraftText.ts sets the text itself.
 */
export function draftVersion(status: DraftStatus): string {
  return `${status.updatedAt}:${status.currentHash}:${status.baseHash}`;
}

export function isUnsaved({ text, builtOn }: EditorText): boolean {
  return text !== builtOn.source;
}

/** The page has another version of the draft: the editor takes over its text only when it holds nothing newer. */
export function afterRefresh(editor: EditorText, server: ServerText): EditorText {
  if (!isUnsaved(editor)) return { text: server.source, builtOn: server };
  // Unsaved text that doesn't build on what the server has now (another tab saved, say) keeps its
  // old `builtOn`: that is how the next save finds out and asks before it replaces the other text.
  const buildsOnIt = server.source === editor.builtOn.source || server.source === editor.text;
  return buildsOnIt ? { ...editor, builtOn: server } : editor;
}
