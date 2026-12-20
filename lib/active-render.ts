import { createHash } from "node:crypto";
import { prepareModules, type ModuleEntry, type PreparedModules } from "@vchernoy/calc";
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

type Snapshot = Extract<PreparedModules, { ok: true }>;

/**
 * Server-only opt-in. The caller must authorize the complete public record for this
 * document and bound the input before decoding it. Even unused fields reach readers.
 * No paths, source code or module options are accepted from the document.
 */
export function renderActiveWithDataset(source: string, name: string, value: unknown): ActiveRenderResult {
  return renderActiveWithModules(source, [{ kind: "value", name, value }]);
}

/** All supplied data and library source go to the reader. Authorize before every call, even on cache hits. */
export function renderActiveWithModules(source: string, entries: readonly ModuleEntry[], cachePolicy: "cache" | "no-store" = "cache"): ActiveRenderResult {
  const snapshot = prepareModules(entries);
  if (!snapshot.ok) {
    return { ok: false, error: "ActiveDocument received invalid public data or Calc modules.", messages: [] };
  }
  return renderChecked(source, snapshot, cachePolicy);
}

export function renderActiveSource(source: string): ActiveRenderResult {
  return renderChecked(source);
}

function renderChecked(source: string, snapshot?: Snapshot, cachePolicy: "cache" | "no-store" = "cache"): ActiveRenderResult {
  const sourceBytes = typeof source === "string" ? Buffer.byteLength(source, "utf8") : Infinity;
  if (sourceBytes > ACTIVE_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument must contain at most 128 KiB of Markdown.", messages: [] };
  }
  const dataBytes = snapshot?.blocks.reduce((n, block) => n + Buffer.byteLength(block.text, "utf8"), 0) ?? 0;
  if (sourceBytes + dataBytes > ACTIVE_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument and its modules must fit within 128 KiB.", messages: [] };
  }
  // Private lesson documents using public modules never enter the public HTML cache.
  if (cachePolicy === "no-store") return renderUncached(source, snapshot);
  // Separate namespaces prevent plain Markdown from impersonating a serialized snapshot.
  const key = snapshot
    ? "dataset:" + createHash("sha256").update(JSON.stringify([source, snapshot.blocks])).digest("hex")
    : createHash("sha256").update(source).digest("hex");
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.result;
  }
  // Shared by every later view: frozen, so no caller can change it for the others.
  const result = renderUncached(source, snapshot);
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

function renderUncached(source: string, modules?: Snapshot): ActiveRenderResult {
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
  if (Buffer.byteLength(rendered.html, "utf8") > ACTIVE_HTML_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument renders to too much HTML (more than 4 MiB). Use fewer or smaller grids, charts or tables.", messages: rendered.messages };
  }
  return { ok: true, html: rendered.html, messages: rendered.messages };
}
