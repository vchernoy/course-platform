/** User-visible message when published MDX changed since draft base hash was recorded. */
export const CONFLICT_MSG =
  "Published file changed since this draft was created. Discard or manually reconcile before publishing.";

/** A server action that threw or never answered (timeout, network, deploy) instead of returning an error. */
export function serverFailureMessage(what: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return `${what} failed${detail}. Reload the page to see what was saved, then try again.`;
}
