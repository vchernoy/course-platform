import { findCollectionItem } from "./content-roots";
import { loadSourcesConfig } from "./sources";
import { isFreshGitHubSource } from "./source-provenance";

/** A platform maintainer must approve an authored source, not merely a site's name or MDX. */
export type TrustedPythonSite = {
  site: string;
  customer: string;
  sourceId: string;
  path?: string;
} & ({ sourceType: "self" } | { sourceType: "github"; repo: string; ref: string });

// This is platform configuration, deliberately empty until the maintainer approves
// a specific source. Never read this decision from site.yaml, MDX or a request.
const TRUSTED_SITES: readonly TrustedPythonSite[] = [];

export function approvedPythonSite(site: string, approved: readonly TrustedPythonSite[] = TRUSTED_SITES): boolean {
  if (!approved.some(entry => entry.site === site)) return false;
  try {
    const item = findCollectionItem("sites", site);
    if (!item) return false;
    const config = loadSourcesConfig();
    const source = config.customers.find(c => c.id === item.customer)?.sources.find(s => s.id === item.root.sourceId);
    if (!source || source.type !== item.root.sourceType) return false;
    return approved.some(entry => {
      if (entry.site !== item.slug || entry.customer !== item.customer || entry.sourceId !== source.id ||
          entry.sourceType !== source.type || (entry.path ?? "") !== (source.path ?? "")) return false;
      if (entry.sourceType === "self") return source.type === "self";
      // Require an explicit ref: a repository default branch can change without a config edit.
      return source.type === "github" && source.repo === entry.repo && source.ref === entry.ref &&
        isFreshGitHubSource(process.cwd(), item.customer, source);
    });
  } catch {
    // Missing/inconsistent roots and ambiguous names must never grant trust.
    return false;
  }
}
