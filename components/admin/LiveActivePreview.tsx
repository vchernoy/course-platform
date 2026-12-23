"use client";

import { ActiveDocumentClient } from "@/components/mdx/ActiveDocumentClient";
import { activeBlockAt, type ActiveBlockAt } from "@/lib/active-block-at";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";

/** Quiet time after a keystroke before the calculator is drawn again. */
const DELAY_MS = 300;
/** A broken block can have hundreds of messages; the first ones say what to mend. */
const MAX_PROBLEMS = 5;

type PlainBlock = Extract<ActiveBlockAt, { kind: "plain" }>;
type Problem = { text: string; warning?: true };

/** The cursor in the editor, or -1 until the author has been in the text. */
function useCursor(editorRef: RefObject<HTMLTextAreaElement | null>): number {
  const visited = useRef(false);
  const subscribe = useCallback(
    (changed: () => void) => {
      const editor = editorRef.current;
      const onFocus = () => {
        visited.current = true;
        changed();
      };
      editor?.addEventListener("focus", onFocus);
      // Browsers differ in where they report a textarea's cursor: on the document or on the field.
      const events = ["input", "keyup", "click", "select"] as const;
      for (const name of events) editor?.addEventListener(name, changed);
      document.addEventListener("selectionchange", changed);
      return () => {
        editor?.removeEventListener("focus", onFocus);
        for (const name of events) editor?.removeEventListener(name, changed);
        document.removeEventListener("selectionchange", changed);
      };
    },
    [editorRef]
  );
  const read = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !visited.current) return -1;
    return editor.selectionDirection === "backward" ? editor.selectionStart : editor.selectionEnd;
  }, [editorRef]);
  return useSyncExternalStore(subscribe, read, () => -1);
}

/**
 * The calculator the author's cursor is in, drawn in the browser as they type with the page's own
 * renderer and options (lib/active-render-core.ts). Nothing shows while the cursor is elsewhere.
 * What needs the server (data, shared modules, a calculator in a file) is left to the Preview button.
 */
export function LiveActivePreview({
  editorRef,
  source,
}: {
  editorRef: RefObject<HTMLTextAreaElement | null>;
  source: string;
}) {
  const id = useId();
  const cursor = useCursor(editorRef);
  // Browsers count the cursor in the field's own value, where every line break is one character.
  const block = useMemo(() => (cursor < 0 ? null : activeBlockAt(source.replace(/\r\n?/g, "\n"), cursor)), [source, cursor]);
  if (!block) return null;
  return (
    <section aria-labelledby={id} className="mt-3 min-w-0 rounded-lg border border-zinc-200 bg-white px-4 py-3 shadow-sm">
      <h3 id={id} className="text-sm font-medium text-zinc-900">
        Calculator at the cursor
      </h3>
      {block.kind === "plain" ? (
        // A new start for each block: the last result of one is never shown for another.
        <PlainPreview key={block.line} {...block} />
      ) : (
        <p className="mt-1 text-xs text-zinc-600">{notHere(block)}</p>
      )}
    </section>
  );
}

function notHere(block: Exclude<ActiveBlockAt, PlainBlock>): string {
  switch (block.kind) {
    case "data":
    case "shared":
      return `This calculator uses ${block.kind}="${block.name}", which is on the server. Press Preview to see it.`;
    case "file":
      return "This calculator is in a file of its own. Press Preview to see it.";
    case "invalid":
      return `Page line ${block.line}: after active-md, use only data="name" or shared="name", and scenario="name".`;
  }
}

function PlainPreview({ line, source, closed, fence }: Omit<PlainBlock, "kind">) {
  const [html, setHtml] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const failed = problems.some((p) => !p.warning);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      if (!closed) {
        setProblems([{ text: `The block that starts on page line ${line} isn’t closed. Add a line with ${fence} after it.` }]);
        return;
      }
      try {
        // The whole ActiveMD renderer: loaded here only, so no reader's page carries it.
        const { renderPlainActive } = await import("@/lib/active-render-core");
        if (!current) return;
        const result = renderPlainActive(source);
        if (result.ok) setHtml(result.html);
        const found = result.messages.map((m): Problem => ({
          // ActiveMD counts lines inside the block, whose text starts on the line after its fence. A
          // message can name another line by that count too: "page line" tells the two apart.
          text: `${m.line === undefined ? "" : `Page line ${line + m.line}: `}${m.message}`,
          ...(m.severity === "error" ? {} : { warning: true }),
        }));
        // Errors first; a limit has no message of its own.
        setProblems([
          ...(!result.ok && !found.some((p) => !p.warning) ? [{ text: result.error }] : []),
          ...found.filter((p) => !p.warning),
          ...found.filter((p) => p.warning),
        ]);
      } catch {
        if (current) setProblems([{ text: "The preview could not load. Press Preview to see the calculator." }]);
      }
    }, DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [line, source, closed, fence]);

  return (
    <>
      <p className="mt-1 text-xs text-zinc-600">
        {failed ? (html === null ? "It can’t be shown yet." : "The last version that worked:")
          : html === null ? "Loading…"
          : "Updates as you type. Values you enter here aren’t saved."}
      </p>
      {problems.length > 0 ? (
        <ul className="mt-2 space-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 [overflow-wrap:anywhere]">
          {problems.slice(0, MAX_PROBLEMS).map((p, i) => (
            <li key={i}>
              {p.warning ? "Warning. " : ""}
              {p.text}
            </li>
          ))}
          {problems.length > MAX_PROBLEMS ? <li>And {problems.length - MAX_PROBLEMS} more.</li> : null}
        </ul>
      ) : null}
      {html === null ? null : (
        // The page's text class, for headings and lists that look as they do there.
        <div className={`lesson-mdx mt-3 min-w-0${failed ? " opacity-50" : ""}`} data-stale={failed || undefined}>
          <ActiveDocumentClient html={html} />
        </div>
      )}
    </>
  );
}
