/** The browser's storage for this site; null when the browser denies it. What is kept there, and under which key, is up to the callers. */
export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
