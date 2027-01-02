/**
 * What is wrong with a course or site that can't be loaded: a mistake in its offering.yaml or
 * site.yaml, or a page file that is missing. Visitors only see that it isn't there, so its team has
 * to be told: in the admin, and by an alert from the build (scripts/sync-sources.ts).
 */
import path from "node:path";
import { findCollectionItem, listCollectionSlugs, type ContentCollection } from "@/lib/content-roots";
import { maskEmails } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { loadSite } from "@/lib/sites";
import { fileErrorText } from "@/lib/yaml-error-text";

/** The message of an error in a file of the content for its team: one line, without email addresses, server paths and parts of a file that isn't YAML. */
export function contentErrorText(e: unknown): string {
  return maskEmails(fileErrorText(e).split(`${process.cwd()}${path.sep}`).join("").split("\n")[0]!);
}

/** Why it can't be loaded (contentErrorText); null when it can. */
export function contentFileProblem(collection: ContentCollection, slug: string): string | null {
  try {
    if (collection === "offerings") loadOffering(slug);
    else loadSite(slug);
    return null;
  } catch (e) {
    return contentErrorText(e);
  }
}

function isConfigured(collection: ContentCollection, slug: string): boolean {
  try {
    return findCollectionItem(collection, slug) !== null;
  } catch {
    return true; // Two sources have it: that is the problem then.
  }
}

/** What an action of the admin answers when the course or site can't be loaded: it isn't there, or its content has a mistake. */
export function notLoadedText(collection: ContentCollection, slug: string): string {
  const problem = isConfigured(collection, slug) ? contentFileProblem(collection, slug) : null;
  if (problem) return `This ${collection === "offerings" ? "course" : "site"} can't be used now, because its content has a mistake: ${problem}`;
  return collection === "offerings" ? "Offering not found." : "Site not found.";
}

/** The customer's courses and sites that can't be loaded: "<slug>: <why>". */
export function refusedContent(customer: string): string[] {
  return (["offerings", "sites"] as const).flatMap((collection) =>
    listCollectionSlugs(collection, customer).flatMap((slug) => {
      const problem = contentFileProblem(collection, slug);
      return problem ? [`${slug}: ${problem}`] : [];
    })
  );
}
