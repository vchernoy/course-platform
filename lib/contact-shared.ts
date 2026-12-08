/** Parts of the site contact form (lib/contact.ts) its browser code needs too. No imports. */

/** The message's limit, the same as Help questions (lib/questions.ts MAX_MESSAGE). */
export const MAX_CONTACT_MESSAGE = 4000;
export const MAX_NAME = 100;
export const MAX_EMAIL = 254;

/** The result of a submit, shown under the form (`?contact=<state>` without JavaScript). */
export const CONTACT_STATES = ["ok", "invalid", "empty", "long", "links", "limit", "signin", "unavailable", "error"] as const;
export type ContactState = (typeof CONTACT_STATES)[number];

export function isContactState(v: unknown): v is ContactState {
  return typeof v === "string" && (CONTACT_STATES as readonly string[]).includes(v);
}
