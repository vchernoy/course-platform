import { createHash } from "node:crypto";
import { prepareModules, type ModuleEntry } from "@vchernoy/calc";
import { ACTIVE_DOCUMENT_MAX_BYTES, utf8Bytes } from "./active-limits";
import { renderActiveUncached, sourceTooLarge, type ActiveModules, type ActiveRenderResult } from "./active-render-core";

export { ACTIVE_HTML_MAX_BYTES } from "./active-limits";
export type { ActiveRenderResult } from "./active-render-core";

/**
 * Recent results by source hash: rendering is deterministic (fixed locale, no clock), and a lesson or
 * page renders its documents on every view. Bounded by entries and by the HTML it holds; least recently
 * used first out. Per server instance.
 */
const CACHE_MAX_ENTRIES = 200;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, { result: ActiveRenderResult; bytes: number }>();
let cachedBytes = 0;

export type CachePolicy = "cache" | "no-store";

/**
 * Server-only opt-in. The caller must authorize the complete public record for this
 * document and bound the input before decoding it. Even unused fields reach readers.
 * No paths, source code or module options are accepted from the document.
 */
export function renderActiveWithDataset(source: string, name: string, value: unknown, cachePolicy: CachePolicy = "cache"): ActiveRenderResult {
  return renderActiveWithModules(source, [{ kind: "value", name, value }], cachePolicy);
}

/** All supplied data and library source go to the reader. Authorize before every call, even on cache hits. */
export function renderActiveWithModules(source: string, entries: readonly ModuleEntry[], cachePolicy: CachePolicy = "cache"): ActiveRenderResult {
  const snapshot = prepareModules(entries);
  if (!snapshot.ok) {
    return { ok: false, error: "ActiveDocument received invalid public data or Calc modules.", messages: [] };
  }
  return renderChecked(source, snapshot, cachePolicy);
}

export function renderActiveSource(source: string): ActiveRenderResult {
  return renderChecked(source);
}

function renderChecked(source: string, snapshot?: ActiveModules, cachePolicy: CachePolicy = "cache"): ActiveRenderResult {
  const tooLarge = sourceTooLarge(source);
  if (tooLarge) return tooLarge;
  const dataBytes = snapshot?.blocks.reduce((n, block) => n + utf8Bytes(block.text), 0) ?? 0;
  if (utf8Bytes(source) + dataBytes > ACTIVE_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "ActiveDocument and its modules must fit within 128 KiB.", messages: [] };
  }
  // Private lesson documents using public modules never enter the public HTML cache, and neither does
  // what an author is still typing (lib/admin-preview-active-action.ts).
  if (cachePolicy === "no-store") return renderActiveUncached(source, snapshot);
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
  const result = renderActiveUncached(source, snapshot);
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
