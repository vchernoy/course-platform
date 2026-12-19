"use client";

import { useContext, useEffect, useRef } from "react";
import { LegacyInputsPath } from "./LegacyInputsProvider";
import { mount, type Mounted } from "@vchernoy/active-runtime";
import { inputsKey, parseSnapshot, sameInputs, sameValue, serializeSnapshot, type InputMap, type InputValue } from "../../lib/active-inputs";

const SAVE_DELAY_MS = 500;
/** Roots whose blocks remember reader inputs; their order on the page numbers the blocks. */
const PERSIST_ATTR = "data-active-persist";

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

/** Authored defaults, read from a detached copy so the visible block is mounted only once. */
function authoredDefaults(doc: HTMLElement) {
  const copy = doc.cloneNode(true) as HTMLElement;
  const probe = mount(copy, { locale: "en-US" });
  try {
    return probe.session.allInputValues();
  } finally {
    probe.destroy();
  }
}

/**
 * One remembered block: restores saved values, saves changes (debounced, and at once when the page is
 * hidden), follows other tabs, and adds a Reset button while the values differ from the author's.
 */
function remember(doc: HTMLElement, key: string, legacyKey?: string): () => void {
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
  doc.after(reset, notice);
  const save = (values: InputMap | null) => {
    const ok = write(key, values, defaults, legacyKey);
    notice.textContent = ok ? "" : "Could not save this block. Changes may be lost on reload.";
    return ok;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const dirty = new Set<string>();
  const current = () => live.session.allInputValues();
  const sync = () => { reset.hidden = sameInputs(current(), defaults); };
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
    if (doc.contains(document.activeElement)) return;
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
    flush();
    unsubscribe();
    reset.removeEventListener("click", onReset);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("storage", onStorage);
    reset.remove();
    notice.remove();
    live.destroy();
  };
}

/**
 * Server-rendered HTML; activate only the nested sanitized ActiveMD roots. With `persist`, reader
 * inputs are remembered in this browser per page and block (#95); admin previews leave it off.
 */
export function ActiveDocumentClient({ html, className = "active-document", persist = false }: { html: string; className?: string; persist?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const legacyPath = useContext(LegacyInputsPath);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    element.innerHTML = html;
    const docs = [...element.querySelectorAll<HTMLElement>(".active-doc")];
    let cleanups: (() => void)[];
    if (persist) {
      const all = [...document.querySelectorAll<HTMLElement>(`[${PERSIST_ATTR}] .active-doc`)];
      cleanups = docs.map((doc) => {
        const index = all.indexOf(doc);
        const key = inputsKey(window.location.pathname, index);
        const legacyKey = legacyPath ? inputsKey(legacyPath, index) : undefined;
        return remember(doc, key, legacyKey === key ? undefined : legacyKey);
      });
    } else {
      cleanups = docs.map((doc) => {
        const live = mount(doc, { locale: "en-US" });
        return () => live.destroy();
      });
    }
    return () => {
      cleanups.forEach((done) => done());
      element.innerHTML = html;
    };
  }, [html, persist, legacyPath]);
  return <div className={className} ref={root} {...(persist ? { [PERSIST_ATTR]: "" } : {})} dangerouslySetInnerHTML={{ __html: html }} />;
}
