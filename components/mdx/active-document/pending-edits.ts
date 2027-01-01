import { sameInputs, type InputMap, type InputValue } from "@/lib/active-inputs";

const SAVE_DELAY_MS = 500;

/**
 * The reader's edits to one calculator that are not saved yet. They are saved together, a moment after
 * the last one or when `flush` is called.
 */
export function createPendingEdits({ defaults, current, saved, save }: {
  defaults: InputMap;
  /** The values on the page. */
  current: () => InputMap;
  /** The values in the browser's storage now. */
  saved: () => InputMap | null;
  /** Saves these values; null means the author's. False if that failed. */
  save: (values: InputMap | null) => boolean;
}) {
  const names = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stopTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  /** What to save: these edits over what is saved now, without inputs that the calculator no longer has. */
  function merged(): InputMap {
    // A focused tab may have skipped a storage event. Preserve other tabs' untouched
    // values rather than overwriting them with a stale local copy.
    const latest = saved();
    const values = current();
    const result = new Map<string, InputValue>(defaults);
    for (const [name, value] of latest ?? []) {
      if (defaults.has(name)) result.set(name, value);
    }
    for (const name of names) result.set(name, values.get(name)!);
    return result;
  }

  /** Saves now. False if that failed; then the edits stay pending. */
  function flush(): boolean {
    if (!names.size) return true;
    stopTimer();
    // A quota error can be temporary. Retry *all* unsaved edits on the next flush.
    const values = merged();
    const ok = save(sameInputs(values, defaults) ? null : values);
    if (ok) names.clear();
    return ok;
  }

  return {
    any: () => names.size > 0,
    flush,
    /** These inputs changed: save a moment later, and also what is still pending from before. */
    add(changed: Iterable<string>) {
      for (const name of changed) if (defaults.has(name)) names.add(name);
      if (!names.size) return;
      stopTimer();
      timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    /** These inputs could not be saved: save them along with the next edit. */
    keep(failed: Iterable<string>) {
      for (const name of failed) names.add(name);
    },
    /** Forgets them: what is saved or shown now is newer. */
    drop() {
      stopTimer();
      names.clear();
    },
  };
}
