import type { InputMap } from "@/lib/active-inputs";
import { namedScenarios } from "../named-scenarios";
import type { ShareBlock } from "../scenario-controls";
import { placeReset } from "./reset-button";
import type { SavedPlace } from "./saved-inputs";
import { startTemporary } from "./temporary";

/**
 * "My scenarios" of a remembered calculator. A named copy opens as a temporary calculation in place of
 * the calculator, which comes back as it was, with its unsaved edits. Undefined when the calculator has no ID.
 */
export function createScenarioShelf({ doc, authoredCopy, current, share, place, scope, reset, notice, panel }: {
  doc: HTMLElement;
  /** A new copy of the document as the author wrote it. */
  authoredCopy: () => HTMLElement;
  current: () => InputMap;
  share: ShareBlock;
  place: SavedPlace;
  scope?: string;
  /** What stands around the calculator and goes away with it. */
  reset: HTMLButtonElement;
  notice: HTMLElement;
  panel: HTMLElement;
}): { remove: () => void } | undefined {
  let closePreview: (() => void) | undefined;
  const shelf: HTMLDetailsElement | undefined = namedScenarios(share, current, (name, snapshot) => {
    // Validate the complete snapshot offscreen. Keep the live document intact,
    // including pending edits, and never write the scenario or name to history.
    const host = document.createElement("div");
    const copy = authoredCopy();
    host.append(copy);
    function leave() {
      closePreview?.();
      shelf?.querySelector("summary")?.focus();
    }
    const cleanup = startTemporary(copy, snapshot, { share, place, named: { name, leave } });
    if (!cleanup || !shelf) return false;
    doc.replaceWith(host);
    for (const el of [reset, notice, panel, shelf]) el.remove();
    closePreview = () => {
      cleanup();
      host.replaceWith(doc, notice, panel, shelf);
      placeReset(doc, reset);
      closePreview = undefined;
    };
    return true;
  }, scope);
  if (!shelf) return undefined;
  panel.after(shelf);
  return {
    /** Also closes an open copy. */
    remove() {
      closePreview?.();
      shelf.remove();
    },
  };
}
