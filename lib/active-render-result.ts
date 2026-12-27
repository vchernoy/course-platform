/** What a page shows for one rendered ActiveMD document. No renderer import: the browser gets the rendered HTML from a Worker. */
import type { RenderMessage } from "@vchernoy/remark-active";
import { ACTIVE_DOCUMENT_MAX_BYTES, ACTIVE_DOCUMENT_TOO_LARGE, ACTIVE_HTML_MAX_BYTES, utf8Bytes } from "./active-limits";

/**
 * One ActiveMD document (a fenced ```active-md block or an `<ActiveDocument>` file) rendered the way
 * the page renders it (components/mdx/ActiveDocument.tsx). `error` is the text the page shows instead
 * of the calculator; `messages` are ActiveMD's own messages (errors and warnings), with lines counted
 * inside the document. The content check (lib/content-check.ts) reports the same result.
 */
export type ActiveRenderResult =
  | { ok: true; html: string; messages: RenderMessage[] }
  | { ok: false; error: string; messages: RenderMessage[] };

/** The locale of every page. */
export const ACTIVE_LOCALE = "en-US";
export const ACTIVE_RENDER_FAILED = "ActiveDocument could not render this Markdown.";
const HTML_TOO_LARGE = "ActiveDocument renders to too much HTML (more than 4 MiB). Use fewer or smaller grids, charts or tables.";

const where = (m: RenderMessage) => `${m.line ?? "?"}:${m.column ?? "?"}`;

/** The error for a source over the limit, before anything reads it. */
export function sourceTooLarge(source: string): ActiveRenderResult | null {
  if (typeof source === "string" && utf8Bytes(source) <= ACTIVE_DOCUMENT_MAX_BYTES) return null;
  return { ok: false, error: ACTIVE_DOCUMENT_TOO_LARGE, messages: [] };
}

/** The page's rules for what ActiveMD returned. */
export function checkRendered(rendered: { html: string; messages: RenderMessage[] }): ActiveRenderResult {
  if (rendered.messages.some((m) => m.severity === "error")) {
    return {
      ok: false,
      error: `ActiveDocument: ${rendered.messages.map((m) => `${where(m)} ${m.message}`).join("; ")}`,
      messages: rendered.messages,
    };
  }
  if (utf8Bytes(rendered.html) > ACTIVE_HTML_MAX_BYTES) return { ok: false, error: HTML_TOO_LARGE, messages: rendered.messages };
  return { ok: true, html: rendered.html, messages: rendered.messages };
}
