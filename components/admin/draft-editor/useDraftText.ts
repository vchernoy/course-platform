import { useState } from "react";
import { useLeaveWarning } from "@/components/admin/useLeaveWarning";
import { useChanged } from "@/components/admin/draft-editor/useChanged";
import { afterRefresh, isUnsaved, type EditorText, type ServerText } from "@/lib/drafts/editor-text";

export type DraftText = EditorText & {
  unsaved: boolean;
  edit: (text: string) => void;
  /** The server has `sent` now. Not what is in the editor by now: newer text counts as unsaved. */
  saved: (sent: EditorText) => void;
  /** Nothing here is to be kept: back to the text the page was sent, so that the next refresh brings the server's. */
  drop: () => void;
};

/**
 * The text in the editor and the server's text it builds on. `server`: what the page has now;
 * `version`: changes when that is another version of the draft (`draftVersion`).
 */
export function useDraftText(server: ServerText, version: string): DraftText {
  const [text, setText] = useState(server.source);
  const [builtOn, setBuiltOn] = useState(server);
  if (useChanged(version)) {
    const next = afterRefresh({ text, builtOn }, server);
    setText(next.text);
    setBuiltOn(next.builtOn);
  }

  // The editor can also be left by a Next.js link, without unloading the document.
  const unsaved = isUnsaved({ text, builtOn });
  useLeaveWarning(unsaved, "The editor has unsaved changes. Leave this page and lose them?");

  return {
    text,
    builtOn,
    unsaved,
    edit: setText,
    saved: (sent) => setBuiltOn({ ...sent.builtOn, source: sent.text }),
    drop() {
      setText(server.source);
      setBuiltOn(server);
    },
  };
}
