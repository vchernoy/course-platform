/**
 * What the admin editor asks the server while the author types, and what it answers
 * (app/api/admin-active-preview, lib/admin-preview-active.ts). The browser's side.
 */
import type { ActiveRenderResult } from "./active-render-core";
import type { ActiveSelection } from "./mdx-active-blocks";

/** The lesson of a course or the page of a site that is being edited. */
export type ActiveBlockPage = { collection: "offerings" | "sites"; slug: string; page: string };

/** `refused`: nothing is wrong with the block, the server doesn't show it to this person or for this page. */
export type ActiveBlockPreview = ActiveRenderResult | { ok: false; refused: string };

/** After this long the request is given up: the next change of the text asks again. */
const TIMEOUT_MS = 30_000;

/** Rejects without an answer: offline, a server error, or none in time. */
export async function askActiveBlock(page: ActiveBlockPage, source: string, selection: ActiveSelection): Promise<ActiveBlockPreview> {
  const res = await fetch("/api/admin-active-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page, source, selection }),
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ActiveBlockPreview;
}
