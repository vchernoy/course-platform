/** User-visible message when published MDX changed since draft base hash was recorded. */
export const CONFLICT_MSG =
  "Published file changed since this draft was created. Discard or manually reconcile before publishing.";

/** The draft or the published file is no longer what the owner was shown; nothing is published. */
export const DRAFT_CHANGED_MSG = "The draft was saved again since you were shown it, so nothing was published.";
export const PUBLISHED_CHANGED_MSG = "The published file changed since you were shown the summary, so nothing was published.";

/** Saving would replace a text that the one in the editor doesn't build on; nothing is saved. */
export const DRAFT_ELSEWHERE_MSG = "This page has a newer saved draft that your text may not include, for example from another tab or from a save that seemed to fail.";
export const PUBLISHED_ELSEWHERE_MSG = "The published text of this page changed meanwhile, and your text may not include that change.";

/**
 * A server action refused to someone who may not do this (any more), or who was signed out. It is an
 * answer, never forbidden(): that would replace the page, and with it text that isn't saved.
 */
export function notAllowedMessage(what: "preview" | "edit" | "publish" | "outline" | "sitePages"): string {
  const [act, done] = {
    preview: ["preview this page", ""],
    edit: ["edit this page", " Nothing was changed on the server, and your text is still in the editor."],
    publish: ["publish this page", " Nothing was published."],
    outline: ["change this course’s outline", " Nothing was saved, and your changes are still here."],
    sitePages: ["change this site’s pages", " Nothing was changed."],
  }[what];
  return `Your account can’t ${act} now. Check in another tab that you’re signed in with the right account.${done}`;
}

/** A server action that threw or never answered (timeout, network, deploy) instead of returning an error. */
export function serverFailureMessage(what: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return `${what} failed${detail}. Reload the page to see what was saved, then try again.`;
}

/** After a publish: what was done, and what the content check noticed on the page it let through. */
export function publishedMessage(r: { message?: string; warnings?: string }): string {
  const done = r.message ?? "Published locally: content MDX updated and draft removed.";
  return r.warnings ? `${done}\n\n${r.warnings}` : done;
}

/** Added after a 422: often a branch that is gone or a rule of the repository, which trying again doesn't change. */
export const GIT_SETTINGS_HINT = "If it keeps failing, check the repository's settings on GitHub: the branch it publishes to, and the rules for that branch.";
