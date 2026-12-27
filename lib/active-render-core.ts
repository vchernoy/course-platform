/**
 * How the server turns an ActiveMD document into HTML, with the options and limits every reader's page
 * uses; lib/active-render.ts adds datasets and a cache. It pulls in the whole ActiveMD renderer, so
 * client code never imports it: the admin editor's preview as you type renders in a Worker
 * (lib/active-render-client.ts).
 */
import type { PreparedModules } from "@vchernoy/calc";
import { renderActive } from "@vchernoy/remark-active";
import { ACTIVE_LOCALE, ACTIVE_RENDER_FAILED, checkRendered, type ActiveRenderResult } from "./active-render-result";

export { sourceTooLarge, type ActiveRenderResult } from "./active-render-result";

export type ActiveModules = Extract<PreparedModules, { ok: true }>;

/** Renders a document whose size the caller has checked. */
export function renderActiveUncached(source: string, modules?: ActiveModules): ActiveRenderResult {
  let rendered: ReturnType<typeof renderActive>;
  try {
    rendered = renderActive(source, { locale: ACTIVE_LOCALE, modules });
  } catch {
    return { ok: false, error: ACTIVE_RENDER_FAILED, messages: [] };
  }
  return checkRendered(rendered);
}
