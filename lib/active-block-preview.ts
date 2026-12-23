/** What the admin editor asks the server while the author types, and what it answers (lib/admin-preview-active-action.ts). */
import type { ActiveRenderResult } from "./active-render-core";

/** The lesson of a course or the page of a site that is being edited. */
export type ActiveBlockPage = { collection: "offerings" | "sites"; slug: string; page: string };

/** `refused`: nothing is wrong with the block, the server doesn't show it to this person or for this page. */
export type ActiveBlockPreview = ActiveRenderResult | { ok: false; refused: string };
