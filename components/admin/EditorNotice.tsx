"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

function useNoticeState() {
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"ok" | "err">("ok");
  return { notice, setNotice, noticeTone, setNoticeTone };
}

const EditorNoticeContext = createContext<ReturnType<typeof useNoticeState> | null>(null);

/**
 * Keeps the draft editor's message ("Published …") while the editor under it starts afresh: a save,
 * a publish and a discard refresh the page, and the editor's `key` changes with the draft.
 */
export function EditorNotice({ children }: { children: ReactNode }) {
  return <EditorNoticeContext value={useNoticeState()}>{children}</EditorNoticeContext>;
}

/** The message kept by <EditorNotice>, or the editor's own where there is none around it. */
export function useEditorNotice() {
  const own = useNoticeState();
  return useContext(EditorNoticeContext) ?? own;
}
