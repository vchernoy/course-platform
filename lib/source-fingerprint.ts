import { createHash } from "node:crypto";
import type { SourcesConfig } from "./sources"; // relative: also loaded by scripts

/**
 * One fingerprint for "which commit of every GitHub content source this site is built from".
 *
 * The build records it in public/build-info.json (scripts/sync-sources.ts). A scheduled workflow
 * computes the same value from the repositories' current branch heads
 * (scripts/sources-fingerprint.ts) and calls the Vercel deploy hook only when the two differ, so
 * a new enrollment, student or lesson goes live within minutes without a build every time.
 */

export type GithubSourceRef = { repo: string; ref?: string; tokenEnv?: string };

/** Every distinct GitHub repository/branch the build clones, across all customers. */
export function githubSources(config: SourcesConfig): GithubSourceRef[] {
  const seen = new Map<string, GithubSourceRef>();
  for (const customer of config.customers) {
    for (const s of customer.sources) {
      if (s.type !== "github") continue;
      const key = sourceKey(s.repo, s.ref);
      if (!seen.has(key)) seen.set(key, { repo: s.repo, ref: s.ref, tokenEnv: s.tokenEnv });
    }
  }
  return [...seen.values()];
}

/** "owner/repo@branch", or "owner/repo@HEAD" for the default branch. */
export function sourceKey(repo: string, ref?: string): string {
  return `${repo.toLowerCase()}@${ref ?? "HEAD"}`;
}

/**
 * sha256 over the sorted "owner/repo@branch=commit" lines. Order-independent; a missing commit
 * (a source that could not be read) is written as "missing", so it never matches a real build.
 */
export function sourcesFingerprint(entries: { repo: string; ref?: string; sha: string | null }[]): string {
  const lines = [...new Set(entries.map((e) => `${sourceKey(e.repo, e.ref)}=${e.sha ?? "missing"}`))].sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Where the build publishes its fingerprint (served as /build-info.json). */
export const BUILD_INFO_FILE = "public/build-info.json";
