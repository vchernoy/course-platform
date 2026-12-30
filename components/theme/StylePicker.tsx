"use client";

import { useId, useSyncExternalStore } from "react";
import { APPEARANCE_KEY, DENSITY_KEY, applyStyle, STYLE_KEY, STYLES, styleChoice, type StyleId } from "@/lib/styles";

const CHANGE_EVENT = "course-platform-style";

// The boot script applies the saved style before hydration; the attribute on <html> is the source of truth.
function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}
const current = (): StyleId => styleChoice(document.documentElement.dataset.activeStyle);
const onServer = (): StyleId => "plain";

const color = () => document.documentElement.dataset.theme ?? "system";
const density = () => document.documentElement.dataset.density ?? "comfortable";

function setPreference(attribute: "theme" | "density", value: string) {
  const key = attribute === "theme" ? APPEARANCE_KEY : DENSITY_KEY;
  const reset = value === "system" || value === "comfortable";
  if (reset) delete document.documentElement.dataset[attribute];
  else document.documentElement.dataset[attribute] = value;
  try {
    if (reset) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* Available until reload when storage is blocked. */ }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

type Props = {
  className?: string;
};

/** Style list for the whole platform; saved in this browser only, nothing is sent. */
export function StylePicker({ className }: Props) {
  const id = useId();
  const panel = useId();
  const appearance = useSyncExternalStore(subscribe, color, () => "system");
  const spacing = useSyncExternalStore(subscribe, density, () => "comfortable");
  const style = useSyncExternalStore(subscribe, current, onServer);

  function choose(value: StyleId): void {
    applyStyle(document.documentElement, value);
    try {
      if (value === "plain") localStorage.removeItem(STYLE_KEY);
      else localStorage.setItem(STYLE_KEY, value);
    } catch {
      /* Storage blocked: the choice still applies until the page reloads. */
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  return (
    <div className={`inline-flex items-center gap-1 ${className ?? ""}`}>
      <label htmlFor={id} className="inline-flex items-center gap-2 text-sm text-zinc-600">
        {/* Keep the accessible label on narrow screens. */}
        <span className="sr-only sm:not-sr-only">Style</span>
        <select
          id={id}
          value={style}
          onChange={(event) => choose(styleChoice(event.target.value))}
          className="max-w-[6rem] rounded-lg border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-800 sm:max-w-none"
        >
          {STYLES.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" popoverTarget={panel} aria-label="Appearance and density" className="min-h-11 min-w-11 rounded-lg border border-zinc-300" title="Appearance and density">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="mx-auto size-5" fill="none" stroke="currentColor" strokeWidth="1.75">
          <path d="M2 7h5m4 0h11M2 17h11m4 0h5" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="17" r="2" />
        </svg>
      </button>
      <div id={panel} popover="auto" className="ap-preferences">
        <label>Appearance
          <select value={appearance} onChange={event => setPreference("theme", event.target.value)}>
            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
        <label>Density
          <select value={spacing} onChange={event => setPreference("density", event.target.value)}>
            <option value="comfortable">Comfortable</option><option value="compact">Compact</option>
          </select>
        </label>
        <button type="button" popoverTarget={panel} popoverTargetAction="hide" className="min-h-11 rounded-lg border px-3">Done</button>
      </div>
    </div>
  );
}
