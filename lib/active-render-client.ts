import { createRenderClient } from "@vchernoy/active-runtime/render";
import { ACTIVE_RENDER_ASSET_PATH } from "./active-render-assets";
import { ACTIVE_LOCALE, ACTIVE_RENDER_FAILED, checkRendered, sourceTooLarge, type ActiveRenderResult } from "./active-render-result";

export const ACTIVE_RENDER_TIMEOUT = "This calculator takes too long to draw. Shorten or simplify it.";
const TOO_MANY = "This calculator gives too much HTML or too many messages to show here.";

/**
 * A plain document (no dataset, no shared modules) drawn in the browser as the page draws it, in a
 * Worker with a deadline: no calculator can hold up the author's typing. The Worker is a file that the
 * build writes (scripts/build-python-highlight.mts), loaded at the first drawing.
 */
export function createActiveRenderer() {
  const client = createRenderClient({
    createWorker: () => new Worker(`${ACTIVE_RENDER_ASSET_PATH}/worker.js`, { type: "module" }),
  });
  return {
    /** `null`: a newer drawing took over. Rejects when there is no Worker to draw in. */
    async render(source: string): Promise<ActiveRenderResult | null> {
      const tooLarge = sourceTooLarge(source);
      if (tooLarge) return tooLarge;
      const outcome = await client.render(source, { locale: ACTIVE_LOCALE });
      const failed = (error: string): ActiveRenderResult => ({ ok: false, error, messages: [] });
      switch (outcome.kind) {
        case "ok": return checkRendered(outcome.payload);
        case "cancelled": return null;
        case "timeout": return failed(ACTIVE_RENDER_TIMEOUT);
        case "source-size":
        case "result-size": return failed(TOO_MANY);
        case "render-error": return failed(ACTIVE_RENDER_FAILED);
        case "unavailable": throw new Error("no render Worker");
      }
    },
    /** Stops a drawing that is still running. */
    cancel: () => client.cancel(),
    /** Stops, and lets the Worker go. A later drawing starts a new one. */
    close: () => client.close(),
  };
}
