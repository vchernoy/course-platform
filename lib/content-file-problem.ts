/**
 * What is wrong with a course or site that can't be loaded: a mistake in its offering.yaml or
 * site.yaml, or a page file that is missing. Visitors only see that it isn't there, so its team has
 * to be told: in the admin, and by an alert from the build (scripts/sync-sources.ts).
 */
import path from "node:path";
import { listCollectionSlugs, type ContentCollection } from "@/lib/content-roots";
import { maskEmails } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { loadSite } from "@/lib/sites";
import { fileErrorText } from "@/lib/yaml-error-text";

/** Why it can't be loaded, without email addresses, server paths and parts of a file that isn't YAML; null when it can. */
export function contentFileProblem(collection: ContentCollection, slug: string): string | null {
  try {
    if (collection === "offerings") loadOffering(slug);
    else loadSite(slug);
    return null;
  } catch (e) {
    return maskEmails(fileErrorText(e).split(`${process.cwd()}${path.sep}`).join("").split("\n")[0]!);
  }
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
