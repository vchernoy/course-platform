"use client";

import { useEffect, useRef } from "react";
import { mount, type Mounted } from "@vchernoy/active-runtime";
import { inputsKey, parseSnapshot, sameInputs, serializeSnapshot } from "../../lib/active-inputs";

const SAVE_DELAY_MS = 500;
let nextNoticeId = 0;
/** Roots whose blocks remember reader inputs; their order on the page numbers the blocks. */
const PERSIST_ATTR = "data-active-persist";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read(key: string): Map<string, number> | null {
  try {
    return parseSnapshot(storage()?.getItem(key));
  } catch {
    return null;
  }
}

function write(key: string, values: ReadonlyMap<string, number> | null): void {
  try {
    const s = storage();
    if (!s) return;
    const text = values ? serializeSnapshot(values) : null;
    if (text) s.setItem(key, text);
    else s.removeItem(key);
  } catch {
    // Private mode, quota, blocked storage: the values stay usable in this page.
  }
}

/** Authored defaults, read from a detached copy so the visible block is mounted only once. */
function authoredDefaults(doc: HTMLElement) {
  const copy = doc.cloneNode(true) as HTMLElement;
  const probe = mount(copy, { locale: "en-US" });
  try {
    return { numeric: probe.session.inputValues(), all: probe.session.allInputValues() };
  } finally {
    probe.destroy();
  }
}

/**
 * One remembered block: restores saved values, saves changes (debounced, and at once when the page is
 * hidden), follows other tabs, and adds a Reset button while the values differ from the author's.
 */
function remember(doc: HTMLElement, key: string): () => void {
  const { numeric: defaults, all } = authoredDefaults(doc);
  const saved = read(key);
  const live: Mounted = mount(doc, { locale: "en-US", ...(saved ? { initialInputs: saved } : {}) });
  if (all.size === 0) return () => live.destroy();

  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "active-inputs-reset";
  reset.textContent = "Reset values";
  reset.setAttribute("data-active-reset", "");
  doc.after(reset);
  // Only array selections are temporary. Numeric checkboxes and single selects persist.
  const hasArrays = all.size > defaults.size;
  if (hasArrays) {
    const groups = doc.querySelectorAll<HTMLFieldSetElement | HTMLSelectElement>(
      "fieldset[data-active-input], select[multiple][data-active-input]",
    );
    for (const group of groups) {
      if (!Array.isArray(all.get(group.dataset.activeInput!))) continue;
      const notice = document.createElement("small");
      notice.className = "active-array-notice";
      notice.id = `active-array-notice-${++nextNoticeId}`;
      notice.textContent = "Selections in this group reset on reload.";
      // Keep the notice out of both the option list and the select's accessible name.
      if (group instanceof HTMLSelectElement) (group.closest("label") ?? group).after(notice);
      else group.append(notice);
      const description = group.getAttribute("aria-describedby");
      group.setAttribute("aria-describedby", [description, notice.id].filter(Boolean).join(" "));
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let applying = false;
  const current = () => new Map(live.session.inputValues());
  const sync = () => {
    reset.hidden = sameInputs(live.session.allInputValues(), all);
  };
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    const values = current();
    write(key, sameInputs(values, defaults) ? null : values);
  };
  sync();
  // What was saved but rejected by the runtime is dropped from storage too.
  if (saved && !sameInputs(saved, current())) write(key, sameInputs(current(), defaults) ? null : current());

  const unsubscribe = live.session.subscribe((changed) => {
    sync();
    if (applying || ![...changed].some((name) => defaults.has(name))) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY_MS);
    // Keep the pending write armed for flush().
  });
  const onReset = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    applying = true;
    live.resetInputs();
    applying = false;
    write(key, null);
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
    const next = e.key === null ? null : parseSnapshot(e.newValue);
    applying = true;
    try {
      // Other tabs only own numeric values. Clearing their storage must leave local selections intact.
      if (!next && !hasArrays) live.resetInputs();
      else for (const [name, value] of next ?? defaults) live.session.set(name, value);
    } finally {
      applying = false;
    }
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
    live.destroy();
  };
}

/**
 * Server-rendered HTML; activate only the nested sanitized ActiveMD roots. With `persist`, reader
 * inputs are remembered in this browser per page and block (#95); admin previews leave it off.
 */
export function ActiveDocumentClient({ html, className = "active-document", persist = false }: { html: string; className?: string; persist?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    element.innerHTML = html;
    const docs = [...element.querySelectorAll<HTMLElement>(".active-doc")];
    let cleanups: (() => void)[];
    if (persist) {
      const all = [...document.querySelectorAll<HTMLElement>(`[${PERSIST_ATTR}] .active-doc`)];
      cleanups = docs.map((doc) => remember(doc, inputsKey(window.location.pathname, all.indexOf(doc))));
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
  }, [html, persist]);
  return <div className={className} ref={root} {...(persist ? { [PERSIST_ATTR]: "" } : {})} dangerouslySetInnerHTML={{ __html: html }} />;
}
