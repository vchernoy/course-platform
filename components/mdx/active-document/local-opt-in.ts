import { sameInputs } from "@/lib/active-inputs";
import { optInKey, serializeOptIn } from "@/lib/active-opt-in";
import { createConsentPanel } from "./consent-panel";
import { createConsentRecord } from "./consent-record";
import { removeEarlierCopies } from "./earlier-copies";
import { createLocalConsent } from "./local-consent";
import { ownId } from "./page-blocks";
import { placeReset, resetButton } from "./reset-button";
import { accepts, authoredDefaults, startSession } from "./session";

/**
 * Explicit local consent for a sensitive named block. The normal persistence,
 * migration and sharing code paths are never entered, even after consent.
 * What is saved and when it is removed: local-consent.ts.
 */
export function startLocalOptIn(doc: HTMLElement, scenario: string, { language, scope, legacyPath, sharePath }: {
  language?: "en" | "ru";
  scope?: string;
  /** Other paths of this page, where an older version of the calculator may have saved inputs. */
  legacyPath?: string;
  sharePath?: string;
}): () => void {
  const record = createConsentRecord(optInKey(location.pathname, scenario, scope));
  const stored = record.load();
  const saved = stored?.revoked ? null : stored;
  // Read the explicit record only, and never accept a partial restore.
  const restore = saved?.values && accepts(doc, saved.values) ? saved.values : null;
  const defaults = authoredDefaults(doc);
  const live = startSession(doc, restore);
  if (!defaults.size) return () => live.destroy();
  const current = () => live.session.allInputValues();
  const isIdentified = () => ownId(doc) === scenario;

  const panel = createConsentPanel({ language, available: record.available, checked: !!saved });
  if (!record.available) panel.say("unavailable");
  else if (saved?.values && !restore) panel.say("incompatible");
  doc.after(panel.element);
  const reset = resetButton(language);
  placeReset(doc, reset);
  const consent = createLocalConsent({
    record, stored, view: panel, isIdentified, serialize: grant => serializeOptIn(grant, current(), defaults),
  });

  const sync = () => { reset.hidden = sameInputs(current(), defaults); };
  const clear = () => { live.resetInputs(); sync(); };
  const changeConsent = () => consent.change(panel.checkbox.checked);
  const clearEarlier = () => {
    if (!isIdentified() || !panel.confirmClearOld()) return;
    panel.say(removeEarlierCopies([location.pathname, legacyPath, sharePath], scenario, scope) ? "oldCleared" : "oldMayRemain");
  };
  const onPageHide = () => { if (!consent.isGiven()) clear(); };
  sync();
  const unsubscribe = live.session.subscribe(() => { sync(); consent.save(); });
  reset.addEventListener("click", clear);
  panel.checkbox.addEventListener("change", changeConsent);
  panel.clearOld.addEventListener("click", clearEarlier);
  window.addEventListener("storage", consent.onStorage);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", consent.reconcile);
  return () => {
    consent.dispose();
    unsubscribe();
    reset.removeEventListener("click", clear);
    panel.checkbox.removeEventListener("change", changeConsent);
    panel.clearOld.removeEventListener("click", clearEarlier);
    window.removeEventListener("storage", consent.onStorage);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", consent.reconcile);
    reset.remove();
    panel.element.remove();
    live.destroy();
  };
}
