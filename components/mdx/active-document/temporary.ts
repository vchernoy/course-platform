import { sameInputs } from "@/lib/active-inputs";
import type { Scenario } from "@/lib/active-scenario";
import { scenarioButton, shareControls, type ShareBlock } from "../scenario-controls";
import { placeReset } from "./reset-button";
import { writeInputs, type SavedPlace } from "./saved-inputs";
import { scenarioBanner, type NamedCopy } from "./scenario-banner";
import { authoredDefaults, startSession } from "./session";

/** A calculation from a link, or a named copy: nothing is saved unless the reader asks for it. The
 * runtime validates every input and control, including cross-field limits. Never
 * silently accept a partial restore. Shared edits have no persistence or tab listeners.
 * Null, and the document as it was, when the calculator doesn't take all the values. */
export function startTemporary(doc: HTMLElement, incoming: Scenario, { share, place, named }: {
  share: ShareBlock;
  /** Where "Save as my values" saves them. */
  place: SavedPlace;
  named?: NamedCopy;
}): (() => void) | null {
  const { values } = incoming;
  const defaults = authoredDefaults(doc);
  if (!defaults.size || defaults.size !== values.size) return null;
  const original = doc.cloneNode(true);
  const live = startSession(doc, values);
  const current = () => live.session.allInputValues();
  if (!sameInputs(current(), values)) {
    live.destroy();
    doc.replaceChildren(...Array.from(original.childNodes));
    return null;
  }
  const atDefaults = () => sameInputs(current(), defaults);
  const banner = scenarioBanner({ incoming, share, named, save: () => writeInputs(place, atDefaults() ? null : current(), defaults) });
  const controls = shareControls(doc, share, current);
  const reset = scenarioButton(share.language === "ru" ? "Сбросить значения" : "Reset values");
  reset.onclick = () => live.resetInputs();
  doc.before(banner);
  doc.after(controls.panel);
  placeReset(doc, reset);
  const refresh = () => {
    reset.hidden = atDefaults();
    controls.refresh();
  };
  refresh();
  const unsubscribe = live.session.subscribe(refresh);
  const frame = requestAnimationFrame(() => {
    if (named) banner.focus({ preventScroll: true });
    banner.scrollIntoView({ block: "start" });
  });
  return () => {
    cancelAnimationFrame(frame);
    unsubscribe();
    live.destroy();
    banner.remove();
    reset.remove();
    controls.panel.remove();
  };
}
