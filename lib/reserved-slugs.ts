/**
 * Slugs that a course's lessons and pages can't have. offering.yaml is checked against them
 * (lib/offering-lessons.ts), and so is a new lesson or page in the outline editor (lib/outline.ts),
 * which runs in the browser: nothing here reads files.
 */

/** Other addresses of the course (`/offerings/<course>/help`), and the live-session note (`<lesson>/live.mdx`). */
export const RESERVED_PAGE_SLUGS: readonly string[] = ["help", "search", "calendar", "telegram", "live"];

/** The folder of the course's downloads: a lesson's files in it would be downloads too. */
export const RESERVED_LESSON_SLUGS: readonly string[] = ["assets"];
