"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { starterInsertion, startersFor } from "@/lib/drafts/starters";

/**
 * "Insert starter": puts a ready-made piece (lib/drafts/starters.ts) into the editor's textarea at
 * the cursor, never over existing text. The browser's own text insertion is used where there is
 * one, so its undo takes the piece out again.
 */
export function InsertStarter({
  variant,
  editorRef,
  onInserted,
}: {
  variant: "lesson" | "site";
  editorRef: RefObject<HTMLTextAreaElement | null>;
  /** The new text, when the browser can't insert it as typing (which the textarea reports itself). */
  onInserted: (text: string) => void;
}) {
  const id = useId();
  const starters = startersFor(variant);
  const [chosen, setChosen] = useState(starters[0]!.id);
  const [status, setStatus] = useState("");
  // Until the author has been in the text there is no cursor to speak of: the piece goes to the end.
  const visited = useRef(false);
  useEffect(() => {
    const editor = editorRef.current;
    const visit = () => {
      visited.current = true;
    };
    // The author may already be in the textarea before hydration/effect setup.
    if (editor && editor.ownerDocument.activeElement === editor) visit();
    editor?.addEventListener("focus", visit);
    return () => editor?.removeEventListener("focus", visit);
  }, [editorRef]);

  function insert() {
    const editor = editorRef.current;
    const starter = starters.find((s) => s.id === chosen);
    if (!editor || !starter) return;
    const cursor = visited.current ? editor.selectionEnd : editor.value.length;
    const { at, insert: text } = starterInsertion(editor.value, cursor, starter.body);
    const expected = editor.value.slice(0, at) + text + editor.value.slice(at);
    editor.focus();
    editor.setSelectionRange(at, at);
    // Deprecated, but the only insertion that browsers put on their undo list.
    let undo = false;
    try {
      undo = document.execCommand("insertText", false, text) && editor.value === expected;
    } catch {
      // Not supported: set below.
    }
    if (!undo && editor.value !== expected) onInserted(expected);
    setStatus(`Inserted “${starter.label}”.${undo ? " Undo takes it out again." : ""}`);
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor={id} className="font-medium text-zinc-700">
        Insert starter
      </label>
      <select
        id={id}
        value={chosen}
        onChange={(e) => setChosen(e.target.value)}
        className="min-w-0 max-w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-zinc-800"
      >
        {starters.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={insert}
        className="rounded-lg border border-zinc-300 bg-white px-4 py-2 font-medium text-zinc-800 hover:bg-zinc-50"
      >
        Insert at the cursor
      </button>
      <span role="status" className="text-xs text-zinc-600">
        {status}
      </span>
    </div>
  );
}
