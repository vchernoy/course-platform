import { createHash } from "node:crypto";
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

/** Rendered HTML larger than this is shown as an error instead (a document of many generated elements). */
export const ACTIVE_HTML_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Recent results by source hash: rendering is deterministic (fixed locale, no clock), and a lesson or
 * page renders its documents on every view. Bounded by entries and by the HTML it holds; least recently
 * used first out. Per server instance.
 */
const CACHE_MAX_ENTRIES = 200;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, { result: ActiveRenderResult; bytes: number }>();
let cachedBytes = 0;

export function renderActiveSource(source: string): ActiveRenderResult {
  if (typeof source !== "string" || Buffer.byteLength(source, "utf8") > ACTIVE_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument must contain at most 128 KiB of Markdown.", messages: [] };
  }
  const key = createHash("sha256").update(source).digest("hex");
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.result;
  }
  // Shared by every later view: frozen, so no caller can change it for the others.
  const result = renderUncached(source);
  Object.freeze(result.messages);
  Object.freeze(result);
  // What the entry holds: the HTML or the error text, and the messages (a broken document can have thousands).
  const bytes = 2 * ((result.ok ? result.html.length : result.error.length) + JSON.stringify(result.messages).length) + 256;
  cache.set(key, { result, bytes });
  cachedBytes += bytes;
  for (const [k, v] of cache) {
    if (cache.size <= CACHE_MAX_ENTRIES && cachedBytes <= CACHE_MAX_BYTES) break;
    cache.delete(k);
    cachedBytes -= v.bytes;
  }
  return result;
}

/** Empties the cache (tests). */
export function clearActiveRenderCache(): void {
  cache.clear();
  cachedBytes = 0;
}

function renderUncached(source: string): ActiveRenderResult {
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
  if (Buffer.byteLength(rendered.html, "utf8") > ACTIVE_HTML_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument renders to too much HTML (more than 4 MiB). Use fewer or smaller grids, charts or tables.", messages: rendered.messages };
  }
  return { ok: true, html: rendered.html, messages: rendered.messages };
}
