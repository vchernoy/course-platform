/** User-visible message when published MDX changed since draft base hash was recorded. */
export const CONFLICT_MSG =
  "Published file changed since this draft was created. Discard or manually reconcile before publishing.";

/** The draft or the published file is no longer what the owner was shown; nothing is published. */
export const DRAFT_CHANGED_MSG = "The draft was saved again since you were shown it, so nothing was published.";
export const PUBLISHED_CHANGED_MSG = "The published file changed since you were shown the summary, so nothing was published.";

/** A server action that threw or never answered (timeout, network, deploy) instead of returning an error. */
export function serverFailureMessage(what: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return `${what} failed${detail}. Reload the page to see what was saved, then try again.`;
}
