import { inputsKey } from "@/lib/active-inputs";
import { namedScenariosKey } from "../named-scenarios";
import { browserStorage } from "./browser-storage";

/**
 * Deletes what a sensitive calculator saved under its ID before it became one: inputs and named copies.
 * Never inspect values or delete by prefix/old position. Only exact named
 * keys under this reader's current path and server-validated legacy path.
 * False when the browser may still have some of them.
 */
export function removeEarlierCopies(paths: (string | undefined)[], scenario: string, scope?: string): boolean {
  const keys = new Set(paths.filter((path): path is string => !!path)
    .flatMap(path => [inputsKey(path, scenario, scope), namedScenariosKey(path, scenario, scope)]));
  try {
    const s = browserStorage();
    if (!s) return false;
    for (const key of keys) s.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
