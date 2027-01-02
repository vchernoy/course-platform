import { sameInputs, sameValue, type InputMap } from "@/lib/active-inputs";
import { shareControls, type ShareBlock } from "../scenario-controls";
import { createPendingEdits } from "./pending-edits";
import { placeReset, resetButton } from "./reset-button";
import { readInputs, savedElsewhere, writeInputs, type SavedPlace } from "./saved-inputs";
import { createScenarioShelf } from "./scenario-shelf";
import { authoredDefaults, startRestartableSession } from "./session";

/**
 * One remembered block: restores saved values, saves changes (debounced, and at once when the page is
 * hidden), follows other tabs, and adds a Reset button while the values differ from the author's.
 */
export function startRemembered(doc: HTMLElement, { place, share, scope, language }: {
  place: SavedPlace;
  /** Only when a link to this calculator is possible (shared-link.ts). */
  share?: ShareBlock;
  scope?: string;
  language?: "en" | "ru";
}): () => void {
  const defaults = authoredDefaults(doc);
  const canonical = readInputs(place.key);
  const saved = canonical ?? (place.legacyKey ? readInputs(place.legacyKey) : null);
  const session = startRestartableSession(doc, saved);
  if (defaults.size === 0) return session.destroy;
  const { current } = session;

  const reset = resetButton(language);
  const notSaved = language === "ru" ? "Не удалось сохранить значения. При перезагрузке страницы изменения могут пропасть."
    : "Could not save this block. Changes may be lost on reload.";
  const notice = document.createElement("small");
  notice.setAttribute("role", "status");
  doc.after(notice);
  placeReset(doc, reset);
  const save = (values: InputMap | null) => {
    const ok = writeInputs(place, values, defaults);
    notice.textContent = ok ? "" : notSaved;
    return ok;
  };
  const edits = createPendingEdits({ defaults, current, saved: () => readInputs(place.key), save });

  const controls = share && shareControls(doc, share, current);
  if (controls) notice.after(controls.panel);
  const shelf = controls && share && createScenarioShelf({
    doc, authoredCopy: session.authoredCopy, current, share, place, scope, reset, notice, panel: controls.panel,
  });
  const sync = () => {
    reset.hidden = sameInputs(current(), defaults);
    controls?.refresh();
  };
  sync();
  // Drop rejected or removed fields. Legacy numeric snapshots omit structured defaults.
  const restored = current();
  if (saved && (!canonical || [...saved].some(([name, value]) => !sameValue(value, restored.get(name))))) {
    // Migrate only values accepted by the current block. Retry the full migration
    // on the next edit if the first write failed (e.g. temporary storage quota).
    if (!save(sameInputs(restored, defaults) ? null : restored) && !canonical) edits.keep(restored.keys());
  }

  session.listen((changed) => {
    sync();
    edits.add(changed);
  });
  const onReset = () => {
    session.reset();
    edits.drop();
    if (!save(null)) edits.keep(defaults.keys());
    sync();
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") edits.flush();
  };
  const onStorage = (event: StorageEvent) => {
    let next = savedElsewhere(event, place.key);
    if (next === undefined) return;
    // Don't rewrite a block the reader is typing in.
    if (document.activeElement !== reset && doc.contains(document.activeElement)) return;
    if (next && edits.any()) {
      // Keep pending edits to disjoint fields. An explicit remote reset wins.
      if (!edits.flush()) return;
      next = readInputs(place.key);
    }
    edits.drop();
    notice.textContent = "";
    session.restart(next);
    if (next) placeReset(doc, reset); // The new content of the document has no button.
    sync();
  };
  reset.addEventListener("click", onReset);
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", edits.flush);
  window.addEventListener("storage", onStorage);

  return () => {
    shelf?.remove();
    edits.flush();
    reset.removeEventListener("click", onReset);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", edits.flush);
    window.removeEventListener("storage", onStorage);
    reset.remove();
    notice.remove();
    controls?.panel.remove();
    session.destroy();
  };
}
