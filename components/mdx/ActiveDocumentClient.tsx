"use client";

import { enhanceSitePython } from "@/lib/site-python-client";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { InputsScope, LegacyInputsPath, ScenarioPage } from "./LegacyInputsProvider";
import { inspectInputs, mount, type Mounted } from "@vchernoy/active-runtime";
import { inputsKey, parseSnapshot, readerKeyPart, sameInputs, sameValue, serializeSnapshot, type InputMap, type InputValue } from "../../lib/active-inputs";

import { optInKey, optInRevokedKey, parseOptIn, readOptInConsent, serializeOptIn } from "../../lib/active-opt-in";
import { carryOverOldValues } from "../../lib/active-carry-over";
import { readScenario, type Scenario, type SharePage } from "../../lib/active-scenario";
import { CATALOG_CARD } from "./CatalogCard";
import { namedScenarios } from "./named-scenarios";
import { scenarioButton, shareControls, type ShareBlock } from "./scenario-controls";

const SAVE_DELAY_MS = 500;
/** Roots whose blocks remember reader inputs; their order on the page numbers the blocks. */
const PERSIST_ATTR = "data-active-persist";
const MEMORY_ATTR = "data-active-memory-only";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read(key: string): InputMap | null {
  try {
    return parseSnapshot(storage()?.getItem(key));
  } catch {
    return null;
  }
}

function write(key: string, values: InputMap | null, defaults: InputMap, legacyKey?: string): boolean {
  try {
    const s = storage();
    if (!s) return false;
    const text = values ? serializeSnapshot(values, defaults) : null;
    if (values && !text) return false; // Keep the last good snapshot and avoid a remote reset.
    if (text) s.setItem(key, text);
    // Keep the original until the replacement is safe. On Reset clear it first
    // so that reloading a now-empty canonical key cannot resurrect old inputs.
    if (legacyKey) s.removeItem(legacyKey);
    if (!text) s.removeItem(key);
    return true;
  } catch {
    // Private mode, quota, blocked storage: the values stay usable in this page.
    return false;
  }
}

/** The Reset command resets the whole ActiveMD session, not one of its groups.
 * Put it inside only when the entire rendered document is a single controls fieldset.
 * Keep the same button (and listener) when a remembered document is rebuilt. */
function placeReset(doc: HTMLElement, reset: HTMLButtonElement): void {
  const group = doc.firstElementChild;
  if (doc.children.length === 1 && group?.matches("fieldset.active-controls")) {
    group.append(reset);
  } else {
    doc.after(reset);
  }
}

/** Authored defaults, inspected without mounting or cloning the visible block. */
function authoredDefaults(doc: HTMLElement) {
  return inspectInputs(doc, { locale: "en-US" }).defaults;
}

/** A completely separate path: authored defaults and an ephemeral Reset, no storage or sharing. */
function ephemeral(doc: HTMLElement, language?: "en" | "ru"): () => void {
  const live = mount(doc, { locale: "en-US" });
  const defaults = live.session.allInputValues();
  if (!defaults.size) return () => live.destroy();
  // No host persistence or sharing: distinguish this mode from remembered blocks.
  const notice = document.createElement("small");
  notice.textContent = language === "ru"
    ? "Этот калькулятор не сохраняет и не передаёт введённые значения."
    : "This calculator does not save or share entered values.";
  doc.after(notice);
  const reset = scenarioButton(language === "ru" ? "Сбросить значения" : "Reset values");
  reset.setAttribute("data-active-reset", "");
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

/**
 * Explicit local consent for a sensitive named block. The normal persistence,
 * migration and sharing code paths are never entered, even after consent.
 * One storage record holds both consent and values. Serialize updates under a
 * per-key Web Lock so a stale tab cannot re-create data after consent is revoked.
 */
function rememberOnDevice(doc: HTMLElement, scenario: string, language?: "en" | "ru", scope?: string,
  legacyPath?: string, sharePath?: string): () => void {
  const ru = language === "ru";
  const key = optInKey(location.pathname, scenario, scope);
  const available = (() => {
    try { return typeof navigator.locks?.request === "function" && typeof crypto.randomUUID === "function"; }
    catch { return false; }
  })();
  const revoked = (s: Storage, token: string) => s.getItem(optInRevokedKey(key, token)) !== null;
  const load = () => {
    const s = storage();
    return available && s ? readOptInConsent(s, key) : null;
  };
  const stored = load();
  const saved = stored?.revoked ? null : stored;
  let grant = saved?.grant;
  let revokeGrant: string | undefined;
  // Read the explicit record only, and never accept a partial restore.
  const restore = saved?.values && accepts(doc, saved.values) ? saved.values : null;
  const defaults = authoredDefaults(doc);
  let disposed = false;
  type RuntimeInputs = ReturnType<Mounted["session"]["allInputValues"]>;
  const live = mount(doc, { locale: "en-US", ...(restore ? { initialInputs: restore as RuntimeInputs } : {}) });
  if (!defaults.size) return () => live.destroy();

  const panel = document.createElement("div");
  panel.className = "active-local-inputs";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.autocomplete = "off";
  checkbox.setAttribute("data-active-local-remember", "");
  checkbox.checked = !!grant;
  checkbox.disabled = !available;
  const label = document.createElement("label");
  label.append(checkbox, ru ? " Запоминать мои значения на этом устройстве" : " Remember my inputs on this device");
  const help = document.createElement("small");
  help.style.display = "block";
  help.textContent = ru
    ? "По умолчанию значения не сохраняются. При включении они хранятся только в этом браузере; другие пользователи устройства могут их увидеть. Не передаются через калькулятор."
    : "Inputs are not saved by default. If enabled, they stay in this browser; others using this device may see them. The calculator does not share or upload them.";
  const forgetOld = scenarioButton(ru ? "Удалить ранее сохранённые значения" : "Clear previously saved values");
  forgetOld.setAttribute("data-active-local-clear-old", "");
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  status.style.display = "block";
  if (!available) status.textContent = ru ? "Безопасное согласование вкладок недоступно; сохранение отключено."
    : "This browser cannot coordinate consent across tabs; remembering is unavailable.";
  else if (saved?.values && !restore) status.textContent = ru ? "Сохранённые значения несовместимы. Использованы исходные значения."
    : "Saved values no longer fit this calculator. Started from defaults.";
  panel.append(label, help, forgetOld, status);
  doc.after(panel);

  const reset = scenarioButton(ru ? "Сбросить значения" : "Reset values");
  reset.setAttribute("data-active-reset", "");
  placeReset(doc, reset);
  const current = () => live.session.allInputValues();
  const sync = () => { reset.hidden = sameInputs(current(), defaults); };
  const stopRemembering = () => {
    grant = undefined;
    checkbox.checked = false;
    status.textContent = ru ? "Сохранение отключено в другой вкладке; текущие изменения временные."
      : "Remembering changed in another tab; current edits are temporary.";
  };
  const failedSave = () => {
    status.textContent = ru ? "Не удалось сохранить значения; при перезагрузке изменения могут пропасть."
      : "Could not save inputs; changes may be lost on reload.";
  };
  // No asynchronous read-modify-write outside this origin's exclusive lock.
  const locked = async (operation: (s: Storage) => void) => navigator.locks.request(key, () => {
    const s = storage();
    if (!s) throw new Error("Storage unavailable");
    operation(s);
  });
  // Under the lock no stale writer can still pass its grant check after this
  // cleanup. Remove the tombstone only once the revoked record is gone.
  const removeGrant = (s: Storage, token: string): boolean => {
    const raw = s.getItem(key);
    const existing = parseOptIn(raw)?.grant;
    const anotherGrant = !!existing && existing !== token;
    if (!anotherGrant && raw !== null) {
      s.removeItem(key);
      if (s.getItem(key) !== null) throw new Error("Could not remove saved inputs");
    }
    s.removeItem(optInRevokedKey(key, token));
    return anotherGrant;
  };
  const removalFailed = (durable: boolean) => {
    status.textContent = durable
      ? ru ? "Запоминание отключено, но сохранённая запись могла остаться. Очистите данные сайта в браузере."
        : "Remembering is off, but the saved record may remain. Clear site data in your browser."
      : ru ? "Не удалось подтвердить отключение или удаление. Повторите попытку или очистите данные сайта в браузере."
        : "Could not confirm revocation or removal. Try again or clear site data in your browser.";
  };
  const cleanupRevoked = (token: string) => {
    void locked(s => {
      // Only an explicit durable revocation marker authorizes this background cleanup.
      if (revoked(s, token)) removeGrant(s, token);
    }).catch(() => { if (!disposed && !grant) removalFailed(true); });
  };
  if (stored?.revoked) cleanupRevoked(stored.grant);
  let pending = false;
  let queued: { grant: string; text: string } | undefined;
  function drain() {
    if (pending || !queued) return;
    pending = true;
    void locked(s => {
      // Capture the latest accepted edit, not the (possibly unmounted) runtime.
      const job = queued;
      queued = undefined;
      if (!job || grant !== job.grant) return;
      if (parseOptIn(s.getItem(key))?.grant !== job.grant || revoked(s, job.grant)) {
        stopRemembering();
        return;
      }
      s.setItem(key, job.text);
      // A different tab can synchronously mark consent revoked while this
      // callback holds the lock. Never leave a stale write eligible to restore.
      if (revoked(s, job.grant)) {
        stopRemembering();
        removeGrant(s, job.grant);
        return;
      }
      if (!disposed) status.textContent = "";
    }).catch(() => {
      queued = undefined;
      if (!disposed && grant) failedSave();
    }).finally(() => {
      pending = false;
      drain();
    });
  }
  function save() {
    if (!grant || disposed) return;
    if (ownId(doc) !== scenario) {
      stopRemembering();
      return;
    }
    const text = serializeOptIn(grant, current(), defaults);
    if (text === null) {
      failedSave();
      return;
    }
    queued = { grant, text };
    drain();
  }
  function changeConsent() {
    checkbox.disabled = true;
    const enabling = checkbox.checked;
    if (enabling) {
      checkbox.checked = false;
      status.textContent = ru ? "Сохранение согласия…" : "Saving local consent…";
      void locked(s => {
        if (disposed) return;
        if (ownId(doc) !== scenario) throw new Error("Ambiguous calculator ID");
        const next = crypto.randomUUID();
        const text = serializeOptIn(next, current(), defaults);
        if (text === null) throw new Error("Snapshot too large");
        // A new grant always uses this page's current inputs, never previous data.
        s.setItem(key, text);
        if (parseOptIn(s.getItem(key))?.grant !== next) throw new Error("Could not save consent");
        grant = next;
        revokeGrant = undefined;
        checkbox.checked = true;
        status.textContent = "";
      }).catch(() => {
        grant = undefined;
        checkbox.checked = false;
        failedSave();
      }).finally(() => { if (!disposed) checkbox.disabled = !available; });
    } else {
      const previous = grant ?? revokeGrant;
      grant = undefined; // Stop local writes immediately, even before the lock is acquired.
      revokeGrant = previous;
      queued = undefined;
      // Mark the specific grant as revoked synchronously: this is durable even
      // if the user closes this tab before the asynchronous lock is acquired.
      // Other tabs and future mounts refuse to restore or save that grant.
      let durable = false;
      if (previous) {
        try {
          const s = storage();
          if (!s) throw new Error("Storage unavailable");
          s.setItem(optInRevokedKey(key, previous), "1");
          durable = revoked(s, previous);
        } catch { /* Keep the pending visual state until actual deletion succeeds. */ }
      }
      checkbox.checked = !durable;
      status.textContent = durable
        ? ru ? "Запоминание отключено. Удаление сохранённой записи…" : "Remembering is off. Removing saved data…"
        : ru ? "Отключение запоминания. Дождитесь подтверждения…" : "Turning off remembering. Wait for confirmation…";
      void locked(s => {
        if (!previous) throw new Error("No consent to revoke");
        const anotherGrant = removeGrant(s, previous);
        revokeGrant = undefined;
        checkbox.checked = false;
        status.textContent = anotherGrant
          ? ru ? "Предыдущее согласие отменено. В другой вкладке включено новое согласие; перезагрузите страницу для управления им."
            : "Previous consent revoked. Another tab enabled a new consent; reload to manage it."
          : ru ? "Запоминание отключено; сохранённые значения этого режима удалены."
            : "Remembering is off; saved inputs for this consent have been removed.";
      }).catch(() => {
        // If storage denied both durable intent and deletion, keep a retryable
        // checked state; we cannot claim the browser will forget on reload.
        checkbox.checked = !durable;
        removalFailed(durable);
      }).finally(() => { if (!disposed) checkbox.disabled = !available; });
    }
  }
  const clearEarlier = () => {
    if (ownId(doc) !== scenario) return;
    if (!window.confirm(ru ? "Удалить старые сохранённые значения и копии только этого калькулятора?"
      : "Remove older saved inputs and copies of this calculator only?")) return;
    // Never inspect values or delete by prefix/old position. Only exact named
    // keys under this reader's current path and server-validated legacy path.
    const keys = new Set([location.pathname, legacyPath, sharePath].filter((path): path is string => !!path)
      .flatMap(path => [inputsKey(path, scenario, scope), "active-scenarios:v1:" + readerKeyPart(scope) + path + ":" + scenario]));
    try {
      const s = storage();
      if (!s) throw new Error("Storage unavailable");
      for (const old of keys) s.removeItem(old);
      status.textContent = ru ? "Ранее сохранённые именованные значения этого калькулятора удалены."
        : "Older named saved values for this calculator have been removed.";
    } catch {
      status.textContent = ru ? "Не удалось подтвердить удаление всех старых значений."
        : "Could not confirm removal of all older saved values.";
    }
  };
  const reconcile = () => {
    if (!grant) return;
    const entry = load();
    if (entry?.grant === grant && !entry.revoked) return;
    stopRemembering();
    if (entry?.revoked) cleanupRevoked(entry.grant);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null || (grant && event.key === optInRevokedKey(key, grant))) reconcile();
  };
  const clear = () => { live.resetInputs(); sync(); };
  const onPageHide = () => { if (!grant) clear(); };
  sync();
  const unsubscribe = live.session.subscribe(() => { sync(); save(); });
  reset.addEventListener("click", clear);
  checkbox.addEventListener("change", changeConsent);
  forgetOld.addEventListener("click", clearEarlier);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", reconcile);
  return () => {
    disposed = true;
    unsubscribe();
    reset.removeEventListener("click", clear);
    checkbox.removeEventListener("change", changeConsent);
    forgetOld.removeEventListener("click", clearEarlier);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", reconcile);
    reset.remove();
    panel.remove();
    live.destroy();
  };
}

/**
 * One remembered block: restores saved values, saves changes (debounced, and at once when the page is
 * hidden), follows other tabs, and adds a Reset button while the values differ from the author's.
 */
function remember(doc: HTMLElement, key: string, legacyKey?: string, share?: ShareBlock, scope?: string): () => void {
  const defaults = authoredDefaults(doc);
  const original = doc.cloneNode(true);
  // Stored arrays may be heterogeneous. The runtime checks every value against
  // its declared shape, domain and size before accepting a saved input.
  type RuntimeInputs = ReturnType<Mounted["session"]["allInputValues"]>;
  const start = (values: InputMap | null) =>
    mount(doc, { locale: "en-US", ...(values ? { initialInputs: values as RuntimeInputs } : {}) });
  const canonical = read(key);
  const saved = canonical ?? (legacyKey ? read(legacyKey) : null);
  let live = start(saved);
  if (defaults.size === 0) return () => live.destroy();

  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "active-inputs-reset";
  reset.textContent = "Reset values";
  reset.setAttribute("data-active-reset", "");
  const notice = document.createElement("small");
  notice.setAttribute("role", "status");
  doc.after(notice);
  placeReset(doc, reset);
  const save = (values: InputMap | null) => {
    const ok = write(key, values, defaults, legacyKey);
    notice.textContent = ok ? "" : "Could not save this block. Changes may be lost on reload.";
    return ok;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const dirty = new Set<string>();
  const current = () => live.session.allInputValues();
  const controls = share && shareControls(doc, share, current);
  let library: HTMLDetailsElement | undefined;
  let closePreview: (() => void) | undefined;
  if (controls && share) {
    notice.after(controls.panel);
    library = namedScenarios(share, current, (name, snapshot) => {
      // Validate the complete snapshot offscreen. Keep the live document intact,
      // including pending edits, and never write the scenario or name to history.
      const host = document.createElement("div");
      const copy = original.cloneNode(true) as HTMLElement;
      host.append(copy);
      function leave() {
        closePreview?.();
        library?.querySelector("summary")?.focus();
      }
      const cleanup = temporary(copy, snapshot, share, key, legacyKey, { name, leave });
      if (!cleanup || !library) return false;
      const shelf = library;
      doc.replaceWith(host);
      for (const el of [reset, notice, controls.panel, shelf]) el.remove();
      closePreview = () => {
        cleanup();
        host.replaceWith(doc, notice, controls.panel, shelf);
        placeReset(doc, reset);
        closePreview = undefined;
      };
      return true;
    }, scope);
    if (library) controls.panel.after(library);
  }
  const sync = () => {
    reset.hidden = sameInputs(current(), defaults);
    controls?.refresh();
  };
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    dirty.clear();
  };
  const flush = () => {
    if (!dirty.size) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    // A focused tab may have skipped a storage event. Preserve other tabs' untouched
    // values rather than overwriting them with a stale local copy.
    const latest = read(key);
    const values = current();
    const merged = new Map<string, InputValue>(defaults);
    for (const [name, value] of latest ?? []) {
      if (defaults.has(name)) merged.set(name, value);
    }
    for (const name of dirty) merged.set(name, values.get(name)!);
    // A quota error can be temporary. Retry *all* unsaved edits on the next flush.
    const ok = save(sameInputs(merged, defaults) ? null : merged);
    if (ok) dirty.clear();
    return ok;
  };
  sync();
  // Drop rejected or removed fields. Legacy numeric snapshots omit structured defaults.
  const restored = current();
  if (saved && (!canonical || [...saved].some(([name, value]) => !sameValue(value, restored.get(name))))) {
    // Migrate only values accepted by the current block. Retry the full migration
    // on the next edit if the first write failed (e.g. temporary storage quota).
    if (!save(sameInputs(restored, defaults) ? null : restored) && !canonical) {
      for (const name of restored.keys()) dirty.add(name);
    }
  }

  const subscribe = () => live.session.subscribe((changed) => {
    sync();
    for (const name of changed) if (defaults.has(name)) dirty.add(name);
    if (!dirty.size) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY_MS);
  });
  let unsubscribe = subscribe();
  const onReset = () => {
    live.resetInputs();
    cancel();
    if (!save(null)) for (const name of defaults.keys()) dirty.add(name);
    sync();
  };
  reset.addEventListener("click", onReset);

  const onHidden = () => {
    if (document.visibilityState === "hidden") flush();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key !== key && e.key !== null) return;
    // Don't rewrite a block the reader is typing in.
    if (document.activeElement !== reset && doc.contains(document.activeElement)) return;
    let next: InputMap | null = e.key === null ? null : parseSnapshot(e.newValue);
    if (e.key !== null && e.newValue !== null && !next) return;
    if (next && dirty.size) {
      // Keep pending edits to disjoint fields. An explicit remote reset wins.
      if (!flush()) return;
      next = read(key);
    }
    // Reuse the same model and control validation as reload, including combined
    // array budgets. The replacement DOM comes exclusively from the authored copy.
    cancel();
    notice.textContent = "";
    unsubscribe();
    if (next) {
      live.destroy();
      doc.replaceChildren(...Array.from(original.cloneNode(true).childNodes));
      live = start(next);
      placeReset(doc, reset);
    } else {
      live.resetInputs();
    }
    unsubscribe = subscribe();
    sync();
  };
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", flush);
  window.addEventListener("storage", onStorage);

  return () => {
    closePreview?.();
    library?.remove();
    flush();
    unsubscribe();
    reset.removeEventListener("click", onReset);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("storage", onStorage);
    reset.remove();
    notice.remove();
    controls?.panel.remove();
    live.destroy();
  };
}

/** The runtime validates every input and control, including cross-field limits. Never
 * silently accept a partial restore. Shared edits have no persistence or tab listeners. */
function temporary(doc: HTMLElement, incoming: Scenario, share: ShareBlock, key: string, legacyKey?: string,
  local?: { name: string; leave: () => void }): (() => void) | null {
  const { values } = incoming;
  const defaults = authoredDefaults(doc);
  if (!defaults.size || defaults.size !== values.size) return null;
  const original = doc.cloneNode(true);
  type RuntimeInputs = ReturnType<Mounted["session"]["allInputValues"]>;
  const live = mount(doc, { locale: "en-US", initialInputs: values as RuntimeInputs });
  const current = () => live.session.allInputValues();
  if (!sameInputs(current(), values)) {
    live.destroy();
    doc.replaceChildren(...Array.from(original.childNodes));
    return null;
  }
  const ru = share.language === "ru";
  const banner = document.createElement("div");
  banner.className = "active-scenario";
  banner.textContent = ru ? "Присланный расчёт. Изменения не сохраняются. " : "Shared calculation. Edits are temporary. ";
  if (local) {
    banner.textContent = ru ? "Сценарий «" + local.name + "». Изменения не сохраняются. "
      : "Scenario “" + local.name + "”. Edits are temporary. ";
    banner.tabIndex = -1;
  }
  if (incoming.revision !== share.revision) {
    banner.append(ru ? "Калькулятор или данные изменились. Результаты пересчитаны и могут отличаться. "
      : "The calculator or data changed. Recalculated results may differ. ");
  } else if (incoming.target && incoming.target.article !== share.article) {
    banner.append(ru ? "Статья обновлена. Версия калькулятора та же. "
      : "The article changed. The calculator version is unchanged. ");
  }
  const leave = scenarioButton(ru ? "Вернуться к своим значениям" : "Return to my values");
  leave.onclick = local?.leave ?? (() => { location.hash = ""; });
  const save = scenarioButton(ru ? "Сохранить как свои" : "Save as my values");
  const notice = document.createElement("small");
  notice.setAttribute("role", "status");
  save.onclick = () => {
    if (!window.confirm(ru ? "Заменить сохранённые на этом устройстве значения текущим расчётом?"
      : "Replace the values saved on this device with the current calculation?")) return;
    const snapshot = current();
    if (write(key, sameInputs(snapshot, defaults) ? null : snapshot, defaults, legacyKey)) {
      location.hash = "";
    } else {
      notice.textContent = ru ? "Сохранить не удалось. Расчёт остаётся временным." : "Could not save. This calculation is still temporary.";
    }
  };
  banner.append(leave);
  if (!local) banner.append(save, notice);
  const controls = shareControls(doc, share, current);
  const reset = scenarioButton(ru ? "Сбросить значения" : "Reset values");
  reset.onclick = () => live.resetInputs();
  doc.before(banner);
  doc.after(controls.panel);
  placeReset(doc, reset);
  const refresh = () => {
    reset.hidden = sameInputs(current(), defaults);
    controls.refresh();
  };
  refresh();
  const unsubscribe = live.session.subscribe(refresh);
  const frame = requestAnimationFrame(() => {
    if (local) banner.focus({ preventScroll: true });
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

/** The ID of the block this calculator is in, when it names this calculator alone. */
function ownId(doc: HTMLElement): string | undefined {
  const block = doc.closest<HTMLElement>("[data-scenario-id]");
  const id = block?.dataset.scenarioId;
  return id && block.querySelectorAll(".active-doc").length === 1 &&
    [...document.querySelectorAll<HTMLElement>("[data-scenario-id]")].filter(b => b.dataset.scenarioId === id).length === 1 ? id : undefined;
}

/** Whether the block takes all these values unchanged, without mounting or cloning DOM. */
function accepts(doc: HTMLElement, values: InputMap): boolean {
  const inspected = inspectInputs(doc, { locale: "en-US", initialInputs: values as ReturnType<Mounted["session"]["allInputValues"]> });
  return inspected.accepted && sameInputs(inspected.values, values);
}

/** Runs with the page's first block, before any of them reads or clears a saved position. */
function carryOver(all: HTMLElement[], scope?: string) {
  try {
    const store = storage();
    if (store) carryOverOldValues(store, window.location.pathname, all.map(doc => ({
      id: ownId(doc),
      fields: () => authoredDefaults(doc).keys(),
      accepts: values => accepts(doc, values),
    })), scope);
  } catch {
    // Blocked or full storage: the blocks start from the author's values.
  }
}

function activate(element: HTMLElement, legacyPath?: string, page?: SharePage, revision?: string, scenario?: string, scope?: string,
  carry?: boolean) {
  const docs = [...element.querySelectorAll<HTMLElement>(".active-doc")];
  const all = [...document.querySelectorAll<HTMLElement>(`[${PERSIST_ATTR}] .active-doc, [${MEMORY_ATTR}] .active-doc`)];
  if (carry) carryOver(all.filter(doc => doc.closest(`[${PERSIST_ATTR}]`)), scope);
  const blocks = [...document.querySelectorAll<HTMLElement>("[data-scenario-revision]")];
  const incoming = page && location.hash.startsWith("#state=") ? readScenario(page.path, location.hash) : null;
  // v2 never falls back to a revision, DOM position, or an input-name similarity match.
  // Older links have no authored ID. Require their exact revision to remain unique.
  const unique = (id: string, named: boolean) =>
    blocks.filter(b => (named ? b.dataset.scenarioId : b.dataset.scenarioRevision) === id).length === 1;
  const ambiguous = scenario && (docs.length !== 1 ||
    [...document.querySelectorAll<HTMLElement>("[data-scenario-id]")].filter(b => b.dataset.scenarioId === scenario).length !== 1);
  // Old positional links must not land in a different, still-shareable block with
  // the same document revision as an opted-out block. Keep that revision inert.
  const reservedRevision = (value: string) => [...document.querySelectorAll<HTMLElement>("[data-memory-revision]")]
    .some(b => b.dataset.memoryRevision === value);
  // An unnamed block can offer only a v1 link; don't offer a link that the
  // receiver will refuse. A uniquely named v2 block can still share safely.
  const share = page && revision && !ambiguous && docs.length === 1 &&
    unique(scenario ?? revision, !!scenario) && (scenario || !reservedRevision(revision))
    ? { ...page, revision, scenario } : undefined;
  const target = incoming?.target?.scenario;
  const reserved = incoming && !target && reservedRevision(incoming.revision);
  const known = incoming && !reserved && unique(target ?? incoming.revision, !!target);
  let invalid = page && location.hash.startsWith("#state=") && blocks[0] === element && !known;
  const cleanups = docs.map((doc) => {
    if (ambiguous) {
      if (incoming && known && (target ? target === scenario : incoming.revision === revision)) invalid = true;
      const live = mount(doc, { locale: "en-US" });
      return () => live.destroy();
    }
    const index = scenario ?? all.indexOf(doc);
    const key = inputsKey(window.location.pathname, index, scope);
    const legacyKey = legacyPath ? inputsKey(legacyPath, index, scope) : undefined;
    if (incoming && known && (target ? target === scenario : incoming.revision === revision)) {
      openCard(element);
      const cleanup = share && temporary(doc, incoming, share, key, legacyKey === key ? undefined : legacyKey);
      if (cleanup) return cleanup;
      invalid = true;
    }
    return remember(doc, key, legacyKey === key ? undefined : legacyKey, share, scope);
  });
  if (invalid) {
    openCard(element);
    const note = document.createElement("p");
    note.setAttribute("role", "status");
    note.textContent = page?.language === "ru" ? "Ссылка устарела или содержит ошибку. Присланные значения не применены."
      : "This link is invalid or out of date. Shared values were not applied.";
    element.prepend(note);
  }
  return cleanups;
}

/** The closed card of a calculator catalog around this document, if it is in one (CatalogCard.tsx). */
const cardOf = (element: HTMLElement) => element.closest<HTMLDetailsElement>("details." + CATALOG_CARD);
function openCard(element: HTMLElement) {
  const card = cardOf(element);
  if (card) card.open = true;
}

/** Whether the address has a shared calculation that this block must show, or whose error it must report (the first block does). */
function addressed(element: HTMLElement, page: SharePage, revision?: string, scenario?: string): boolean {
  if (!location.hash.startsWith("#state=")) return false;
  const incoming = readScenario(page.path, location.hash);
  const target = incoming?.target?.scenario;
  return (!!incoming && (target ? target === scenario : incoming.revision === revision)) ||
    document.querySelector("[data-scenario-revision]") === element;
}

/** Only a server-selected public article can enable sharing. */
export function ActiveDocumentClient({ html, className = "active-document", persist = false, revision, scenario, carryOver = false, highlightPython = false, memoryOnly = false, localOptIn = false, language }: {
  html: string; className?: string; persist?: boolean; revision?: string; scenario?: string;
  /** Site-only opt-out, distinct from passive/editor rendering. */
  memoryOnly?: boolean; localOptIn?: boolean; language?: "en" | "ru";
  /** Values saved by position may move to a new scenario ID: lessons only (lib/active-carry-over.ts). */
  carryOver?: boolean;
  /** Only a server-approved, explicitly requested site preview may set this. */
  highlightPython?: boolean;
}) {
  const root = useRef<HTMLFieldSetElement>(null);
  const legacyPath = useContext(LegacyInputsPath);
  const page = useContext(ScenarioPage);
  // When another person signs in without a full reload, the page refreshes with their scope: the
  // effect below saves pending edits under the previous key, then starts again from the author's HTML.
  const scope = useContext(InputsScope);
  const remembering = persist && !memoryOnly;
  const enabled = remembering && revision && page ? page : undefined;
  const localSharePath = localOptIn ? page?.path : undefined;
  // React may replace the authored HTML on an update before passive effects run.
  // Disable synchronously at that commit, but keep the expensive mount in the passive effect.
  useLayoutEffect(() => {
    if (root.current) root.current.disabled = true;
  }, [html, persist, remembering, legacyPath, enabled, revision, scenario, scope, carryOver, highlightPython, memoryOnly, localOptIn, language, localSharePath]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let cleanups: (() => void)[] = [];
    let started = false;
    function restart(host: HTMLFieldSetElement) {
      // No control may accept a reader edit until the new session and its listeners are ready.
      host.disabled = true;
      started = true;
      cleanups.forEach(done => done());
      host.innerHTML = html;
      cleanups = remembering ? activate(host, legacyPath, enabled, revision, scenario, scope, carryOver)
        : [...host.querySelectorAll<HTMLElement>(".active-doc")].map(doc => {
          if (memoryOnly) return localOptIn && scenario && ownId(doc) === scenario
            ? rememberOnDevice(doc, scenario, language, scope, legacyPath, localSharePath)
            : ephemeral(doc, language);
          const live = mount(doc, { locale: "en-US" });
          return () => live.destroy();
        });
      if (highlightPython && !persist) cleanups.push(enhanceSitePython(host));
      host.disabled = false;
    }
    // In a closed card the document starts when the card is first opened: starting the dozens of a
    // catalog at once blocks a phone for seconds. A shared link starts and opens its own card.
    const card = cardOf(element);
    const waits = () => !!card && !card.open && !(enabled && addressed(element, enabled, revision, scenario));
    const onToggle = () => { if (!started && !waits()) restart(element); };
    // "toggle" comes a moment after the card opens, and starting draws the document again: a number typed in
    // between would be lost. So a click opens the card and starts the document in one step.
    const onClick = (event: MouseEvent) => {
      if (!card || card.open || started || event.defaultPrevented) return;
      if (!(event.target instanceof Element) || event.target.closest("summary")?.parentElement !== card) return;
      event.preventDefault();
      card.open = true;
      restart(element);
    };
    if (!waits()) restart(element);
    card?.addEventListener("click", onClick);
    card?.addEventListener("toggle", onToggle);
    let previous = enabled ? location.hash : "";
    const onHash = () => {
      if ((previous.startsWith("#state=") || location.hash.startsWith("#state=")) && (started || !waits())) restart(element);
      previous = location.hash;
    };
    if (enabled) window.addEventListener("hashchange", onHash);
    return () => {
      card?.removeEventListener("click", onClick);
      card?.removeEventListener("toggle", onToggle);
      window.removeEventListener("hashchange", onHash);
      cleanups.forEach(done => done());
      element.disabled = true;
      element.innerHTML = html;
    };
  }, [html, persist, remembering, legacyPath, enabled, revision, scenario, scope, carryOver, highlightPython, memoryOnly, localOptIn, language, localSharePath]);
  return <fieldset disabled role="presentation" data-active-shell="" className={className} ref={root} {...(remembering ? { [PERSIST_ATTR]: "" } : memoryOnly ? { [MEMORY_ATTR]: "" } : {})}
    data-active-opt-in={memoryOnly && localOptIn ? "" : undefined} data-scenario-revision={enabled ? revision : undefined} data-memory-revision={memoryOnly ? revision : undefined} data-scenario-id={remembering || memoryOnly ? scenario : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}
