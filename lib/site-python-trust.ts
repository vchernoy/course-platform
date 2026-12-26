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

// Platform-maintainer approvals for specific authored sources, never from site.yaml, MDX or a request.
// Dream on Python is generated from its public canonical Markdown; static coloring only.
const TRUSTED_SITES: readonly TrustedPythonSite[] = [
  { site: "dream-python", customer: "vchernoy", sourceId: "dream-python", sourceType: "github", repo: "vchernoy/dreampython", ref: "main" },
  { site: "dream-python-ru", customer: "vchernoy", sourceId: "dream-python", sourceType: "github", repo: "vchernoy/dreampython", ref: "main" },
];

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
