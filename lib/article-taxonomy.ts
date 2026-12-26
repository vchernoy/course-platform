/** Narrow, public-only article index view. No host/filesystem imports in the client bundle. */
export const ARTICLE_TAXONOMY_LIMITS = {
  sourceBytes: 1024 * 1024,
  payloadBytes: 512 * 1024,
  rows: 5_000,
  concepts: 256,
  selection: 32,
} as const;

export type ArticleTaxonomy = {
  readonly concepts: readonly { id: string; label: string; parents: readonly string[]; count: number }[];
  readonly rows: readonly { href: string; topics: readonly string[] }[];
};

export type TopicMatch = "all" | "any";

/** Only rows already included in the server's public projection have memberships.
 * Compute each used concept's ancestors once; related edges never enter this view. */
export function articleTopicMembership(data?: ArticleTaxonomy): Map<string, ReadonlySet<string>> {
  const memberships = new Map<string, ReadonlySet<string>>();
  if (!data) return memberships;
  const parents = new Map(data.concepts.map(concept => [concept.id, concept.parents]));
  const closure = new Map<string, ReadonlySet<string>>();
  function ancestors(id: string): ReadonlySet<string> {
    const cached = closure.get(id);
    if (cached) return cached;
    const found = new Set<string>(), stack = [id];
    while (stack.length) {
      const next = stack.pop()!;
      if (found.has(next) || !parents.has(next)) continue;
      found.add(next);
      stack.push(...parents.get(next)!);
    }
    closure.set(id, found);
    return found;
  }
  for (const row of data.rows) {
    const found = new Set<string>();
    for (const id of row.topics) for (const ancestor of ancestors(id)) found.add(ancestor);
    memberships.set(row.href, found);
  }
  return memberships;
}

export function matchesArticleTopics(membership: ReadonlySet<string> | undefined, selected: readonly string[], mode: TopicMatch): boolean {
  if (!selected.length) return true;
  return mode === "all"
    ? selected.every(id => membership?.has(id))
    : selected.some(id => membership?.has(id));
}
