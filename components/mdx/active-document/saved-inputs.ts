/** The ordinary saved inputs in the browser (lib/active-inputs.ts has their format). Sensitive calculators never read or write them. */
import { inputsKey, parseSnapshot, serializeSnapshot, type InputMap } from "@/lib/active-inputs";

/** Where one calculator saves its inputs. */
export type SavedPlace = {
  key: string;
  /** Where it saved them before the page moved. */
  legacyKey?: string;
};

/** `block` is the calculator's position on the page or its ID. */
export function savedPlace(pathname: string, legacyPath: string | undefined, block: number | string, scope?: string): SavedPlace {
  const key = inputsKey(pathname, block, scope);
  const legacyKey = legacyPath ? inputsKey(legacyPath, block, scope) : undefined;
  return { key, legacyKey: legacyKey === key ? undefined : legacyKey };
}

export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readInputs(key: string): InputMap | null {
  try {
    return parseSnapshot(browserStorage()?.getItem(key));
  } catch {
    return null;
  }
}

/** Saves these values, or clears the saved ones. False if that failed. */
export function writeInputs({ key, legacyKey }: SavedPlace, values: InputMap | null, defaults: InputMap): boolean {
  try {
    const s = browserStorage();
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

/** What another tab has just saved under this key: null when it cleared it, undefined when the event says nothing usable. */
export function savedElsewhere(event: Pick<StorageEvent, "key" | "newValue">, key: string): InputMap | null | undefined {
  if (event.key === null) return null;
  if (event.key !== key) return undefined;
  if (event.newValue === null) return null;
  return parseSnapshot(event.newValue) ?? undefined;
}
