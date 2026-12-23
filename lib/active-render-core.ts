/**
 * How an ActiveMD document becomes HTML, with the options and limits every reader's page uses. No
 * Node modules: the server (lib/active-render.ts) adds datasets and a cache, and the admin editor
 * loads this file in the browser, on demand, for its preview as you type
 * (components/admin/LiveActivePreview.tsx). It pulls in the whole ActiveMD renderer, so client code
 * loads it only with a dynamic import() from an admin page.
 */
import type { PreparedModules } from "@vchernoy/calc";
import { renderActive, type RenderMessage } from "@vchernoy/remark-active";
import { ACTIVE_DOCUMENT_MAX_BYTES, ACTIVE_HTML_MAX_BYTES, utf8Bytes } from "./active-limits";

/**
 * One ActiveMD document (a fenced ```active-md block or an `<ActiveDocument>` file) rendered the way
 * the page renders it (components/mdx/ActiveDocument.tsx). `error` is the text the page shows instead
 * of the calculator; `messages` are ActiveMD's own messages (errors and warnings), with lines counted
 * inside the document. The content check (lib/content-check.ts) reports the same result.
 */
export type ActiveRenderResult =
  | { ok: true; html: string; messages: RenderMessage[] }
  | { ok: false; error: string; messages: RenderMessage[] };

export type ActiveModules = Extract<PreparedModules, { ok: true }>;

const where = (m: RenderMessage) => `${m.line ?? "?"}:${m.column ?? "?"}`;

/** The error for a source over the limit, before anything reads it. */
export function sourceTooLarge(source: string): ActiveRenderResult | null {
  if (typeof source === "string" && utf8Bytes(source) <= ACTIVE_DOCUMENT_MAX_BYTES) return null;
  return { ok: false, error: "ActiveDocument must contain at most 128 KiB of Markdown.", messages: [] };
}

/** Renders a document whose size the caller has checked. */
export function renderActiveUncached(source: string, modules?: ActiveModules): ActiveRenderResult {
  let rendered: ReturnType<typeof renderActive>;
  try {
    rendered = renderActive(source, { locale: "en-US", modules });
  } catch {
    return { ok: false, error: "ActiveDocument could not render this Markdown.", messages: [] };
  }
  if (rendered.messages.some((m) => m.severity === "error")) {
    return {
      ok: false,
      error: `ActiveDocument: ${rendered.messages.map((m) => `${where(m)} ${m.message}`).join("; ")}`,
      messages: rendered.messages,
    };
  }
  if (utf8Bytes(rendered.html) > ACTIVE_HTML_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument renders to too much HTML (more than 4 MiB). Use fewer or smaller grids, charts or tables.", messages: rendered.messages };
  }
  return { ok: true, html: rendered.html, messages: rendered.messages };
}

/** A plain document (no dataset, no shared modules), for the browser. */
export function renderPlainActive(source: string): ActiveRenderResult {
  return sourceTooLarge(source) ?? renderActiveUncached(source);
}
