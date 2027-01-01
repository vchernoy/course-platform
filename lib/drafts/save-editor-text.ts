import type { DraftMutationResult, SeenTexts } from "@/lib/draft-action-result";
import type { EditorText } from "@/lib/drafts/editor-text";
import { sourceHashInBrowser } from "@/lib/drafts/source-hash-client";

/**
 * Saves the text of the editor as the draft. When the server has a text that this one doesn't build
 * on, it saves nothing and the author is asked; after a yes the text is sent again, without what it
 * builds on, and replaces the other. Rejects when a request does.
 */
export async function saveEditorText(
  { text, builtOn }: EditorText,
  save: (text: string, seen?: SeenTexts) => Promise<DraftMutationResult>,
  ask: (question: string) => boolean
): Promise<DraftMutationResult> {
  const sourceHash = await sourceHashInBrowser(builtOn.source);
  const r = await save(text, sourceHash === undefined ? undefined : { sourceHash, publishedHash: builtOn.publishedHash });
  if (r.ok || !r.changed) return r;
  if (ask(`${r.error}\n\nSave the text of this editor in its place?`)) return save(text);
  return { ok: false, error: `Not saved. ${r.error} Your text is still here. To compare, open this page in another tab.` };
}
