import { scenarioButton } from "../scenario-controls";

/** The Reset button of a calculator. The caller hides it while the values are the author's. */
export function resetButton(language?: "en" | "ru"): HTMLButtonElement {
  const reset = scenarioButton(language === "ru" ? "Сбросить значения" : "Reset values");
  reset.setAttribute("data-active-reset", "");
  return reset;
}

/** The Reset command resets the whole ActiveMD session, not one of its groups.
 * Put it inside only when the entire rendered document is a single controls fieldset.
 * Keep the same button (and listener) when a remembered document is rebuilt. */
export function placeReset(doc: HTMLElement, reset: HTMLButtonElement): void {
  const group = doc.firstElementChild;
  if (doc.children.length === 1 && group?.matches("fieldset.active-controls")) {
    group.append(reset);
  } else {
    doc.after(reset);
  }
}
