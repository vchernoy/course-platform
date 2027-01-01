import { sameInputs } from "@/lib/active-inputs";
import { placeReset, resetButton } from "./reset-button";
import { startSession } from "./session";

/** A completely separate path: authored defaults and an ephemeral Reset, no storage or sharing. */
export function startMemoryOnly(doc: HTMLElement, language?: "en" | "ru"): () => void {
  const live = startSession(doc);
  const defaults = live.session.allInputValues();
  if (!defaults.size) return () => live.destroy();
  // No host persistence or sharing: distinguish this mode from remembered blocks.
  const notice = document.createElement("small");
  notice.textContent = language === "ru"
    ? "Этот калькулятор не сохраняет и не передаёт введённые значения."
    : "This calculator does not save or share entered values.";
  doc.after(notice);
  const reset = resetButton(language);
  placeReset(doc, reset);
  const sync = () => { reset.hidden = sameInputs(live.session.allInputValues(), defaults); };
  const clear = () => { live.resetInputs(); sync(); };
  sync();
  const unsubscribe = live.session.subscribe(sync);
  reset.addEventListener("click", clear);
  window.addEventListener("pagehide", clear);
  return () => {
    unsubscribe();
    reset.removeEventListener("click", clear);
    window.removeEventListener("pagehide", clear);
    reset.remove();
    notice.remove();
    live.destroy();
  };
}
