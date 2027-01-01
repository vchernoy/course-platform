import { scenarioButton } from "../scenario-controls";
import { CONSENT_LABELS, CONSENT_STATUS } from "./consent-texts";
import type { ConsentView } from "./local-consent";

/** The controls of the local opt-in: the checkbox with its warning, "Clear previously saved values" and a status line. */
export function createConsentPanel({ language = "en", available, checked }: {
  language?: "en" | "ru";
  /** Without it the checkbox stays disabled. */
  available: boolean;
  checked: boolean;
}) {
  const element = document.createElement("div");
  element.className = "active-local-inputs";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.autocomplete = "off";
  checkbox.setAttribute("data-active-local-remember", "");
  checkbox.checked = checked;
  checkbox.disabled = !available;
  const label = document.createElement("label");
  label.append(checkbox, " " + CONSENT_LABELS.remember[language]);
  const help = document.createElement("small");
  help.style.display = "block";
  help.textContent = CONSENT_LABELS.help[language];
  const clearOld = scenarioButton(CONSENT_LABELS.clearOld[language]);
  clearOld.setAttribute("data-active-local-clear-old", "");
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  status.style.display = "block";
  element.append(label, help, clearOld, status);
  const view: ConsentView = {
    check(on) { checkbox.checked = on; },
    setBusy(busy) { checkbox.disabled = busy || !available; },
    say(text) { status.textContent = text ? CONSENT_STATUS[text][language] : ""; },
  };
  return {
    ...view,
    element,
    checkbox,
    clearOld,
    confirmClearOld: () => window.confirm(CONSENT_LABELS.confirmClearOld[language]),
  };
}
