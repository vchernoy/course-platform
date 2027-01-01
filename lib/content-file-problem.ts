/**
 * What is wrong with a course or site that can't be loaded: a mistake in its offering.yaml or
 * site.yaml, or a page file that is missing. Visitors only see that it isn't there, so its team has
 * to be told: in the admin, and by an alert from the build (scripts/sync-sources.ts).
 */
import path from "node:path";
import { YAMLParseError } from "yaml";
import { listCollectionSlugs, type ContentCollection } from "@/lib/content-roots";
import { maskEmails } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { loadSite } from "@/lib/sites";

/**
 * What some YAML errors repeat from the file, which may be a passcode: "Unresolved alias (…): abc123", "The !abc123!
 * tag has no suffix", "Invalid escape sequence \Uabc123". In "Missing , or : between flow map items" the colon is meant.
 */
const PART_OF_THE_FILE = /(?<=\S): .*?(?=(?: at line \d+, column \d+:?)?$)|(?<=^The) !.*(?= tag has no suffix)|(?<=^Invalid escape sequence) .*?(?= at line \d+, column \d+:?$)/;

/** Why it can't be loaded, without email addresses, server paths and parts of a file that isn't YAML; null when it can. */
export function contentFileProblem(collection: ContentCollection, slug: string): string | null {
  try {
    if (collection === "offerings") loadOffering(slug);
    else loadSite(slug);
    return null;
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).split(`${process.cwd()}${path.sep}`).join("");
    // A YAML error goes on with a picture of the file; its first line has the place.
    const line = message.split("\n")[0]!;
    const isYaml = e instanceof YAMLParseError || e instanceof ReferenceError; // The second is for an unknown `*alias`.
    return maskEmails(isYaml ? line.replace(PART_OF_THE_FILE, "") : line);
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
