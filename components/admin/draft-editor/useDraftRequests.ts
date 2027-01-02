import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Notice } from "@/components/admin/draft-editor/EditorNotice";
import { useChanged } from "@/components/admin/draft-editor/useChanged";
import type { DraftText } from "@/components/admin/draft-editor/useDraftText";
import type { DraftPageClient, MdxPreviewResult } from "@/lib/draft-page-client";
import { publishedMessage, serverFailureMessage } from "@/lib/drafts/publish-messages";
import { saveEditorText } from "@/lib/drafts/save-editor-text";

/**
 * The editor's requests, and what the last ones left on the screen: a notice and a preview. `pending`:
 * the buttons wait for an answer, or for the refresh after it.
 */
export function useDraftRequests(client: DraftPageClient, draft: DraftText, initialPreview: MdxPreviewResult, version: string) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<Notice | null>(null);
  // `request` counts the previews asked for and the new versions of the page: only the answer to the last one is shown.
  const [shown, setShown] = useState({ preview: initialPreview, request: 0 });
  if (useChanged(version)) setShown({ preview: initialPreview, request: shown.request + 1 });

  /** An answer without words leaves no notice. */
  function say(tone: Notice["tone"], text: string) {
    setNotice(text ? { tone, text } : null);
  }

  function showFailure(err: unknown) {
    say("err", serverFailureMessage("The server request", err));
  }

  function runPreview(highlightPython: boolean) {
    const request = shown.request + 1;
    const show = (preview: MdxPreviewResult) => setShown((now) => (now.request === request ? { preview, request } : now));
    setNotice(null);
    setShown((now) => ({ ...now, request }));
    startTransition(() => {
      void client.preview(draft.text, highlightPython).then(show, (err: unknown) => show({ ok: false, error: serverFailureMessage("Preview", err) }));
    });
  }

  function save() {
    const sent = draft; // as it is at the click, also when the answer comes
    setNotice(null);
    async function run() {
      const r = await saveEditorText(sent, client.save, (question) => window.confirm(question));
      if (!r.ok) {
        say("err", r.error);
        return;
      }
      draft.saved(sent);
      say("ok", "Draft saved (not published).");
      // As a transition it keeps Publish disabled until the page has the new draft.
      startTransition(() => router.refresh());
    }
    startTransition(() => run().catch(showFailure));
  }

  function discard() {
    if (!window.confirm("Discard your local draft for this page, and any text here that isn’t saved? Published content is unchanged.")) {
      return;
    }
    setNotice(null);
    startTransition(() =>
      // Returned, so Save stays off until the answer: a save in between would be shown as discarded.
      client.discard().then((r) => {
        if (!r.ok) {
          say("err", r.error);
          return;
        }
        draft.drop();
        say("ok", "Draft discarded. Showing published source.");
        startTransition(() => router.refresh());
      }, showFailure)
    );
  }

  /** After PublishDialog has published the draft. */
  function published(r: { message?: string; warnings?: string }) {
    say("ok", publishedMessage(r));
    startTransition(() => router.refresh());
  }

  return { pending, notice, preview: shown.preview, clearNotice: () => setNotice(null), runPreview, save, discard, published };
}
