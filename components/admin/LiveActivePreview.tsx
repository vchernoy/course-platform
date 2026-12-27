"use client";

import { ActiveDocumentClient } from "@/components/mdx/ActiveDocumentClient";
import { activeBlockAt, type ActiveBlockAt } from "@/lib/active-block-at";
import type { ActiveBlockPreview } from "@/lib/active-block-preview";
import { ACTIVE_DOCUMENT_MAX_BYTES, ACTIVE_DOCUMENT_TOO_LARGE, utf8Bytes } from "@/lib/active-limits";
import { createActiveRenderer } from "@/lib/active-render-client";
import type { ActiveRenderResult } from "@/lib/active-render-result";
import type { ActiveSelection } from "@/lib/mdx-active-blocks";
import { oneAtATime } from "@/lib/one-at-a-time";
import { Component, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

/** Quiet time after a keystroke before the calculator is drawn again. */
const DELAY_MS = 300;
/** The same for a calculator that the server draws. */
const SERVER_DELAY_MS = 800;
/** After this long without an answer the author is told that the server is slow. */
const SLOW_SERVER_MS = 10_000;
/** Longest wait, for a calculator that takes seconds to draw. */
const MAX_DELAY_MS = 5000;
/** A broken block can have hundreds of messages; the first ones say what to mend. */
const MAX_PROBLEMS = 5;

type PlainBlock = Extract<ActiveBlockAt, { kind: "plain" }>;
type ServerBlock = Extract<ActiveBlockAt, { kind: "data" | "shared" }>;
type Problem = { text: string; warning?: true };
type AskServer = ReturnType<typeof oneAtATime<{ source: string; selection: ActiveSelection }, ActiveBlockPreview>>;

/**
 * Putting a calculator on the page holds up typing, so a calculator that is slow to draw is drawn only after a longer pause:
 * three times what drawing it took last time.
 */
export function previewDelay(lastTookMs: number, least = DELAY_MS): number {
  return Math.min(MAX_DELAY_MS, Math.max(least, 3 * lastTookMs));
}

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
      // The author can be in the text before this runs; no focus event comes for that.
      if (editor && document.activeElement === editor) visited.current = true;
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
 * renderer and options, in a Worker (lib/active-render-client.ts). Nothing shows while the cursor is elsewhere.
 * One with a dataset or shared modules is drawn by the server, which has them: `renderOnServer`
 * (lib/active-block-preview.ts). A calculator in a file is left to the Preview button.
 */
export function LiveActivePreview({
  editorRef,
  source,
  renderOnServer,
}: {
  editorRef: RefObject<HTMLTextAreaElement | null>;
  source: string;
  /** For the page being edited, which stays the same as long as the editor does. */
  renderOnServer: (source: string, selection: ActiveSelection) => Promise<ActiveBlockPreview>;
}) {
  const cursor = useCursor(editorRef);
  // Kept here, above the block at the cursor, so that the whole editor has one request out at most.
  const [askServer] = useState((): AskServer => oneAtATime(({ source, selection }) => renderOnServer(source, selection)));
  return (
    <PreviewBoundary>
      <CalculatorAtCursor cursor={cursor} source={source} askServer={askServer} />
    </PreviewBoundary>
  );
}

/** An unexpected error in the preview must not take the editor, with text that isn't saved, off the page. */
class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
        The preview of the calculator at the cursor stopped because of an unexpected error. Your text is still in the editor.{" "}
        <button type="button" onClick={() => this.setState({ failed: false })} className="font-medium underline">
          Show the preview again
        </button>
      </p>
    );
  }
}

function CalculatorAtCursor({ cursor, source, askServer }: { cursor: number; source: string; askServer: AskServer }) {
  const id = useId();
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
      ) : block.kind === "file" || block.kind === "invalid" ? (
        <p className="mt-1 text-xs text-zinc-600">{notHere(block)}</p>
      ) : (
        <ServerPreview key={block.line} {...block} askServer={askServer} />
      )}
    </section>
  );
}

function notHere(block: Exclude<ActiveBlockAt, PlainBlock | ServerBlock>): string {
  switch (block.kind) {
    case "file":
      return "This calculator is in a file of its own. Press Preview to see it.";
    case "invalid":
      return `Page line ${block.line}: after active-md, use only data="name" or shared="name", scenario="name", and optional literal persist="false" or persist="opt-in" for named site calculators.`;
  }
}

const notClosed = (line: number, fence: string): Problem => ({
  text: `The block that starts on page line ${line} isn’t closed. Add a line with ${fence} after it.`,
});

/**
 * What to say about a result. ActiveMD counts lines inside the block, whose text starts on the line
 * after its fence (page line `line`). `whereElse` goes before an error that has no message of its own.
 */
function problemsOf(result: ActiveRenderResult, line: number, whereElse = ""): Problem[] {
  const found = result.messages.map((m): Problem => ({
    // A message can name another line by that count too: "page line" tells the two apart.
    text: `${m.line === undefined ? "" : `Page line ${line + m.line}: `}${m.message}`,
    ...(m.severity === "error" ? {} : { warning: true }),
  }));
  // Errors first.
  return [
    ...(!result.ok && !found.some((p) => !p.warning) ? [{ text: whereElse + result.error }] : []),
    ...found.filter((p) => !p.warning),
    ...found.filter((p) => p.warning),
  ];
}

/** How long the page was held up to put the last calculator on it and start it; rendering it doesn't hold it up. */
function useDrawingTime(html: string | null) {
  const drawing = useRef({ startedAt: 0, tookMs: 0 });
  useEffect(() => {
    if (html !== null) drawing.current.tookMs = performance.now() - drawing.current.startedAt;
  }, [html]);
  return drawing;
}

function PlainPreview({ line, source, closed, fence }: Omit<PlainBlock, "kind">) {
  const [html, setHtml] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const drawing = useDrawingTime(html);
  const [renderer] = useState(createActiveRenderer);
  useEffect(() => () => renderer.close(), [renderer]);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      if (!closed) {
        setProblems([notClosed(line, fence)]);
        return;
      }
      try {
        const result = await renderer.render(source);
        if (!current || !result) return;
        drawing.current.startedAt = performance.now();
        if (result.ok) setHtml(result.html);
        setProblems(problemsOf(result, line));
      } catch {
        if (current) setProblems([{ text: "The preview could not load. Press Preview to see the calculator." }]);
      }
    }, previewDelay(drawing.current.tookMs));
    return () => {
      current = false;
      clearTimeout(timer);
      renderer.cancel();
    };
  }, [line, source, closed, fence, drawing, renderer]);

  return <LastDrawing html={html} problems={problems} />;
}

/**
 * A calculator with a dataset or shared modules. The server reads them, checks that this page may use
 * them and sends the HTML that the page would have. Its limit on the text is checked here too, so
 * that an oversized block isn't sent.
 */
function ServerPreview({ line, source, closed, fence, kind, name, askServer }: ServerBlock & { askServer: AskServer }) {
  const [html, setHtml] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const drawing = useDrawingTime(html);

  useEffect(() => {
    let callOff = () => {};
    let slow: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      if (!closed) {
        setProblems([notClosed(line, fence)]);
        return;
      }
      if (utf8Bytes(source) > ACTIVE_DOCUMENT_MAX_BYTES) {
        setProblems([{ text: ACTIVE_DOCUMENT_TOO_LARGE }]);
        return;
      }
      slow = setTimeout(() => setProblems([{ text: "The server hasn’t answered yet." }]), SLOW_SERVER_MS);
      callOff = askServer({ source, selection: { kind, name } }, (result) => {
        clearTimeout(slow);
        if (!result) {
          setProblems([{ text: "The server can’t be reached, or you were signed out (check in another tab). Your text is still in the editor; the preview asks again when you type." }]);
        } else if ("refused" in result) {
          setProblems([{ text: `${result.refused} Your text is still in the editor.` }]);
        } else {
          drawing.current.startedAt = performance.now();
          if (result.ok) setHtml(result.html);
          // A dataset or a bundle that can't be used is named on the block's first line.
          setProblems(problemsOf(result, line, `Page line ${line}: `));
        }
      });
    }, previewDelay(drawing.current.tookMs, SERVER_DELAY_MS));
    return () => {
      clearTimeout(timer);
      clearTimeout(slow);
      callOff();
    };
  }, [line, source, closed, fence, kind, name, askServer, drawing]);

  return <LastDrawing html={html} problems={problems} />;
}

/** The last version that worked, dimmed while the text has an error, and what is wrong. */
function LastDrawing({ html, problems }: { html: string | null; problems: Problem[] }) {
  const failed = problems.some((p) => !p.warning);
  return (
    <>
      <p className="mt-1 text-xs text-zinc-600">
        {failed ? (html === null ? "It can’t be shown yet." : "The last version that worked:")
          : html === null ? "Loading…"
          : "Updates when you pause typing. Values you enter here aren’t saved."}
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
