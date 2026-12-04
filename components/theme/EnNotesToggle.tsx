"use client";

import { useId, useSyncExternalStore } from "react";
import { applyEnNotes, EN_NOTES_KEY } from "@/lib/ru-notes";

const CHANGE_EVENT = "course-platform-en-notes";

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}
// The boot script sets the attribute before hydration; it is the source of truth.
const current = () => document.documentElement.dataset.enNotes === "on";
const onServer = () => false;

/** Switch for optional English text in Russian pages (`:en[…]`, `:::en`); saved in this browser only. */
export function EnNotesToggle({ className }: { className?: string }) {
  const id = useId();
  const on = useSyncExternalStore(subscribe, current, onServer);

  function set(value: boolean) {
    applyEnNotes(document.documentElement, value);
    try {
      if (value) localStorage.setItem(EN_NOTES_KEY, "on");
      else localStorage.removeItem(EN_NOTES_KEY);
    } catch {
      /* Storage blocked: applies until the page reloads. */
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  return (
    <label htmlFor={id} className={`inline-flex cursor-pointer items-center gap-2 text-sm text-zinc-700 ${className ?? ""}`}>
      <input id={id} type="checkbox" className="h-4 w-4" checked={on} onChange={(e) => set(e.target.checked)} />
      <span lang="en">Show English</span>
    </label>
  );
}
