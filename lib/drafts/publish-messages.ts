/** User-visible message when published MDX changed since draft base hash was recorded. */
export const CONFLICT_MSG =
  "Published file changed since this draft was created. Discard or manually reconcile before publishing.";

/** The draft or the published file is no longer what the owner was shown; nothing is published. */
export const DRAFT_CHANGED_MSG = "The draft was saved again since you were shown it, so nothing was published.";
export const PUBLISHED_CHANGED_MSG = "The published file changed since you were shown the summary, so nothing was published.";

/** Saving would replace a text that the one in the editor doesn't build on; nothing is saved. */
export const DRAFT_ELSEWHERE_MSG = "This page has a newer saved draft that your text may not include, for example from another tab or from a save that seemed to fail.";
export const PUBLISHED_ELSEWHERE_MSG = "The published text of this page changed meanwhile, and your text may not include that change.";

/** A server action that threw or never answered (timeout, network, deploy) instead of returning an error. */
export function serverFailureMessage(what: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return `${what} failed${detail}. Reload the page to see what was saved, then try again.`;
}
