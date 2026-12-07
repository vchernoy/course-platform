import { renderActive, type RenderMessage } from "@vchernoy/remark-active";
import { ACTIVE_DOCUMENT_MAX_BYTES } from "./active-document";

/**
 * One ActiveMD document (a fenced ```active-md block or an `<ActiveDocument>` file) rendered the way
 * the page renders it (components/mdx/ActiveDocument.tsx). `error` is the text the page shows instead
 * of the calculator; `messages` are ActiveMD's own messages (errors and warnings), with lines counted
 * inside the document. The content check (lib/content-check.ts) reports the same result.
 */
export type ActiveRenderResult =
  | { ok: true; html: string; messages: RenderMessage[] }
  | { ok: false; error: string; messages: RenderMessage[] };

const where = (m: RenderMessage) => `${m.line ?? "?"}:${m.column ?? "?"}`;

export function renderActiveSource(source: string): ActiveRenderResult {
  if (typeof source !== "string" || Buffer.byteLength(source, "utf8") > ACTIVE_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument must contain at most 128 KiB of Markdown.", messages: [] };
  }
  let rendered: ReturnType<typeof renderActive>;
  try {
    rendered = renderActive(source, { locale: "en-US" });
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
  return { ok: true, html: rendered.html, messages: rendered.messages };
}
