/**
 * Site-local taxonomy v1 (#380). No filesystem, rendering, auth, or client dependencies.
 * The caller must inject an already-authorized row universe. Never use this graph itself
 * as a public vocabulary: it contains unpublished metadata, including historical aliases.
 */

export const TOPIC_LIMITS = {
  bytes: 1024 * 1024,
  concepts: 2_000, // active + retired
  parents: 8,
  related: 16, // symmetric degree, not just authored outgoing edges
  aliases: 12, // per alternate/hidden list, per locale
  oldSlugs: 12,
  label: 160,
  description: 500,
  depth: 32, // nodes including the concept
  closurePairs: 250_000,
  rows: 100_000,
  topicsPerRow: 16,
  postings: 1_000_000, // combined exact + inclusive postings
  selection: 32,
} as const;

export type TopicLocale = "en" | "ru";
const LOCALES: readonly TopicLocale[] = ["en", "ru"];
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/;
const lengths = { id: 48, slug: 100 };
const CONTROLS = /[\p{Cc}\p{Cf}\p{Cs}]/u;

export class TopicValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TopicValidationError";
  }
}

function reject(where: string, why: string): never {
  // Paths use fixed schema keys and array indices; do not echo authored values.
  throw new TopicValidationError(`${where}: ${why}`);
}

function mapping(value: unknown, where: string, keys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) reject(where, "expected a mapping");
  const result = value as Record<string, unknown>;
  if (keys && Object.keys(result).some(key => !keys.includes(key))) reject(where, "unknown field");
  return result;
}

function sequence(value: unknown, where: string, cap: number): unknown[] {
  if (!Array.isArray(value)) reject(where, "expected a list");
  if (value.length > cap) reject(where, `list exceeds ${cap} entries`);
  return value;
}

function key(value: unknown, where: string, type: keyof typeof lengths): string {
  if (typeof value !== "string" || value.length > lengths[type] || !ID.test(value)) reject(where, `invalid ${type}`);
  return value;
}

function plainText(value: unknown, where: string, cap: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > cap || CONTROLS.test(value)) {
    reject(where, "invalid plain text");
  }
  return value;
}

/** NFC, Unicode lower-case (not full casefold), whitespace and two hyphen variants. No other folds. */
export function normalizeTopicLabel(value: string): string {
  if (CONTROLS.test(value) || value.length > TOPIC_LIMITS.label) return "";
  return value.normalize("NFC").toLowerCase().normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[\u2010\u2011]/gu, "-");
}

function keyList(value: unknown, where: string, cap: number, type: keyof typeof lengths = "id"): string[] {
  if (value === undefined) return [];
  const result = sequence(value, where, cap).map((item, i) => key(item, `${where}[${i}]`, type));
  if (new Set(result).size !== result.length) reject(where, "duplicate entry");
  return result;
}

function labelList(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  const result = sequence(value, where, TOPIC_LIMITS.aliases)
    .map((item, i) => plainText(item, `${where}[${i}]`, TOPIC_LIMITS.label));
  return result;
}

type LocalLabels = {
  preferred: string;
  alternate: readonly string[];
  hidden: readonly string[];
  description?: string;
};

export type TopicConcept = {
  readonly id: string;
  readonly slug: string;
  readonly labels: Readonly<Record<TopicLocale, Readonly<LocalLabels>>>;
  readonly parents: readonly string[];
  readonly oldSlugs: readonly string[];
};

export type TopicGraph = {
  readonly concepts: ReadonlyMap<string, TopicConcept>;
  /** Includes the node itself. */
  readonly ancestors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly related: ReadonlyMap<string, ReadonlySet<string>>;
  readonly retired: ReadonlyMap<string, string>;
  readonly slugs: ReadonlyMap<string, string>;
  readonly aliases: Readonly<Record<TopicLocale, ReadonlyMap<string, string>>>;
  readonly closurePairs: number;
};

function localLabels(raw: unknown, where: string): Record<TopicLocale, LocalLabels> {
  const o = mapping(raw, where, LOCALES);
  const one = (locale: TopicLocale): LocalLabels => {
    const p = `${where}.${locale}`;
    const v = mapping(o[locale], p, ["preferred", "alternate", "hidden", "description"]);
    return {
      preferred: plainText(v.preferred, p + ".preferred", TOPIC_LIMITS.label),
      alternate: labelList(v.alternate, p + ".alternate"),
      hidden: labelList(v.hidden, p + ".hidden"),
      ...(v.description === undefined ? {} : { description: plainText(v.description, p + ".description", TOPIC_LIMITS.description) }),
    };
  };
  return { en: one("en"), ru: one("ru") };
}

/** Throw only bounded, value-free diagnostics for version/shape/graph failures. */
export function parseTopicGraph(raw: unknown): TopicGraph {
  const root = mapping(raw, "taxonomy", ["version", "concepts", "retired"]);
  if (root.version !== 1) reject("taxonomy.version", "expected version 1");
  const rows = sequence(root.concepts, "concepts", TOPIC_LIMITS.concepts);
  const tombstones = root.retired === undefined ? [] : sequence(root.retired, "retired", TOPIC_LIMITS.concepts - rows.length);
  const concepts = new Map<string, TopicConcept>();
  const locations = new Map<string, string>();
  const declaredRelated = new Map<string, string[]>();
  const retired = new Map<string, string>();
  const slugs = new Map<string, string>();
  const aliases = { en: new Map<string, string>(), ru: new Map<string, string>() };

  function addSlug(slug: string, target: string, where: string) {
    if (slugs.has(slug)) reject(where, "duplicate slug or slug tombstone");
    slugs.set(slug, target);
  }
  function addAlias(locale: TopicLocale, label: string, target: string, where: string) {
    const normalized = normalizeTopicLabel(label);
    if (!normalized) reject(where, "invalid normalized label");
    const existing = aliases[locale].get(normalized);
    if (existing && existing !== target) reject(where, "ambiguous normalized label");
    aliases[locale].set(normalized, target);
  }

  for (const [i, row] of rows.entries()) {
    const where = `concepts[${i}]`;
    const v = mapping(row, where, ["id", "slug", "labels", "parents", "related", "oldSlugs"]);
    const id = key(v.id, where + ".id", "id");
    if (concepts.has(id)) reject(where + ".id", "duplicate concept ID");
    const slug = key(v.slug, where + ".slug", "slug");
    const oldSlugs = keyList(v.oldSlugs, where + ".oldSlugs", TOPIC_LIMITS.oldSlugs, "slug");
    const labels = localLabels(v.labels, where + ".labels");
    const parents = keyList(v.parents, where + ".parents", TOPIC_LIMITS.parents);
    declaredRelated.set(id, keyList(v.related, where + ".related", TOPIC_LIMITS.related));
    concepts.set(id, { id, slug, oldSlugs, labels, parents });
    locations.set(id, where);
    addSlug(slug, id, where + ".slug");
    for (const old of oldSlugs) addSlug(old, id, where + ".oldSlugs");
    for (const locale of LOCALES) {
      const l = labels[locale];
      for (const label of [l.preferred, ...l.alternate, ...l.hidden]) addAlias(locale, label, id, where + ".labels." + locale);
    }
  }

  for (const [i, row] of tombstones.entries()) {
    const where = `retired[${i}]`;
    const v = mapping(row, where, ["id", "slug", "redirectTo", "oldSlugs", "aliases"]);
    const id = key(v.id, where + ".id", "id");
    if (concepts.has(id) || retired.has(id)) reject(where + ".id", "duplicate concept ID");
    const target = key(v.redirectTo, where + ".redirectTo", "id");
    // Flatten redirects during an editorial merge; no redirect chains, cycles or dead ends.
    if (!concepts.has(target)) reject(where + ".redirectTo", "redirect must target an active concept");
    retired.set(id, target);
    addSlug(key(v.slug, where + ".slug", "slug"), target, where + ".slug");
    for (const slug of keyList(v.oldSlugs, where + ".oldSlugs", TOPIC_LIMITS.oldSlugs, "slug")) addSlug(slug, target, where + ".oldSlugs");
    if (v.aliases !== undefined) {
      const a = mapping(v.aliases, where + ".aliases", LOCALES);
      for (const locale of LOCALES) {
        for (const label of labelList(a[locale], where + ".aliases." + locale)) {
          addAlias(locale, label, target, where + ".aliases." + locale);
        }
      }
    }
  }

  // A bounded DFS (stack length checked BEFORE descent), with memoized ancestor sets.
  const ancestors = new Map<string, Set<string>>();
  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  let closurePairs = 0;
  function visit(id: string, stackDepth: number): Set<string> {
    const prior = ancestors.get(id);
    if (prior) return prior;
    const where = locations.get(id) ?? "concepts";
    if (visiting.has(id)) reject(where + ".parents", "parent cycle");
    if (stackDepth > TOPIC_LIMITS.depth) reject(where + ".parents", "parent depth limit exceeded");
    visiting.add(id);
    const found = new Set([id]);
    let depth = 1;
    for (const parent of concepts.get(id)!.parents) {
      if (!concepts.has(parent)) reject(where + ".parents", "parent must be active");
      for (const ancestor of visit(parent, stackDepth + 1)) found.add(ancestor);
      depth = Math.max(depth, 1 + depths.get(parent)!);
    }
    if (depth > TOPIC_LIMITS.depth) reject(where + ".parents", "parent depth limit exceeded");
    closurePairs += found.size;
    if (closurePairs > TOPIC_LIMITS.closurePairs) reject("concepts", "ancestor closure limit exceeded");
    visiting.delete(id);
    depths.set(id, depth);
    ancestors.set(id, found);
    return found;
  }
  for (const id of concepts.keys()) visit(id, 1);

  const related = new Map([...concepts.keys()].map(id => [id, new Set<string>()]));
  for (const [id, neighbors] of declaredRelated) {
    const where = locations.get(id)! + ".related";
    for (const neighbor of neighbors) {
      if (!concepts.has(neighbor)) reject(where, "related concept must be active");
      if (ancestors.get(id)!.has(neighbor) || ancestors.get(neighbor)!.has(id)) reject(where, "related overlaps ancestry");
      const left = related.get(id)!;
      const right = related.get(neighbor)!;
      if (left.has(neighbor)) reject(where, "duplicate related edge; write it once");
      left.add(neighbor);
      right.add(id);
      if (left.size > TOPIC_LIMITS.related || right.size > TOPIC_LIMITS.related) reject(where, "related degree limit exceeded");
    }
  }
  return { concepts, ancestors, related, retired, slugs, aliases, closurePairs };
}

export type TopicAliasMatch = { kind: "found"; id: string } | { kind: "unknown" | "ambiguous" };
export function resolveTopicLabel(graph: TopicGraph, label: string, locale?: TopicLocale): TopicAliasMatch {
  const normal = normalizeTopicLabel(label);
  const ids = new Set((locale ? [locale] : LOCALES).flatMap(l => graph.aliases[l].get(normal) ?? []));
  if (ids.size === 1) return { kind: "found", id: [...ids][0]! };
  return { kind: ids.size ? "ambiguous" : "unknown" };
}

/** Explicit assignments do not silently canonicalize a retired ID. */
export function parseTopicAssignment(graph: TopicGraph, raw: unknown): string[] {
  if (!Array.isArray(raw)) reject("topics", "expected a list");
  const ids = keyList(raw, "topics", TOPIC_LIMITS.topicsPerRow);
  for (const id of ids) if (!graph.concepts.has(id)) reject("topics", "assignment must name an active concept");
  return ids;
}

export function redundantTopics(graph: TopicGraph, ids: readonly string[]): string[] {
  return ids.filter(id => ids.some(other => id !== other && graph.ancestors.get(other)?.has(id)));
}

export type AuthorizedTopicRow = { readonly id: string; readonly topics: readonly string[] };
export type TopicIndex = {
  readonly universe: ReadonlySet<string>;
  readonly exact: ReadonlyMap<string, ReadonlySet<string>>;
  readonly inclusive: ReadonlyMap<string, ReadonlySet<string>>;
  readonly graph: TopicGraph;
};

export function buildTopicIndex(graph: TopicGraph, rows: readonly AuthorizedTopicRow[]): TopicIndex {
  if (rows.length > TOPIC_LIMITS.rows) reject("rows", "row limit exceeded");
  const universe = new Set<string>();
  const exact = new Map<string, Set<string>>();
  const inclusive = new Map<string, Set<string>>();
  let postings = 0;
  function add(set: Map<string, Set<string>>, topic: string, row: string) {
    let ids = set.get(topic);
    if (!ids) set.set(topic, ids = new Set());
    if (ids.has(row)) return;
    if (++postings > TOPIC_LIMITS.postings) reject("rows", "posting limit exceeded");
    ids.add(row);
  }
  for (const row of rows) {
    if (typeof row.id !== "string" || row.id.length > 120 || !ID.test(row.id) || universe.has(row.id)) reject("rows", "invalid or duplicate canonical row");
    universe.add(row.id);
    for (const id of parseTopicAssignment(graph, row.topics)) {
      add(exact, id, row.id);
      for (const ancestor of graph.ancestors.get(id)!) add(inclusive, ancestor, row.id);
    }
  }
  return { universe, exact, inclusive, graph };
}

/** Empty selection means the injected U (including untagged rows), even for Any. */
export function queryTopics(index: TopicIndex, selected: readonly string[], mode: "all" | "any", exact = false): Set<string> {
  if (selected.length > TOPIC_LIMITS.selection) return new Set();
  if (!selected.length) return new Set(index.universe);
  const ids = [...new Set(selected.map(id => index.graph.retired.get(id) ?? id))];
  const postings = exact ? index.exact : index.inclusive;
  // Unknown IDs and concepts with zero authorized rows both have empty postings.
  // They do not disclose existence or disturb the set union/intersection laws.
  const sets = ids.map(id => postings.get(id) ?? new Set<string>());
  if (mode === "all") {
    const shortest = [...sets].sort((a, b) => a.size - b.size)[0]!;
    return new Set([...shortest].filter(id => sets.every(s => s.has(id))));
  }
  const result = new Set<string>();
  for (const set of sets) for (const id of set) result.add(id);
  return result;
}

export type PublicTopicPayload = {
  readonly locale: TopicLocale;
  readonly rows: readonly AuthorizedTopicRow[];
  readonly concepts: readonly {
    id: string;
    slug: string;
    label: string;
    parents: readonly string[];
    related: readonly string[];
    exactCount: number;
    inclusiveCount: number;
  }[];
};

/** Serialize only active concepts with public inclusive membership. No retired/empty/hidden labels,
 * aliases, descriptions, or postings beyond the supplied universe. */
export function publicTopicPayload(index: TopicIndex, locale: TopicLocale): PublicTopicPayload {
  const publicIds = new Set(index.inclusive.keys());
  // Construct rows from the index, not arbitrary metadata supplied a second time.
  const topicsByRow = new Map<string, string[]>();
  for (const [topic, members] of index.exact) {
    for (const id of members) {
      let list = topicsByRow.get(id);
      if (!list) topicsByRow.set(id, list = []);
      list.push(topic);
    }
  }
  return {
    locale,
    rows: [...index.universe].map(id => ({ id, topics: topicsByRow.get(id) ?? [] })),
    concepts: [...index.graph.concepts.values()].filter(c => publicIds.has(c.id)).map(c => ({
      id: c.id, slug: c.slug, label: c.labels[locale].preferred,
      parents: c.parents.filter(id => publicIds.has(id)),
      related: [...index.graph.related.get(c.id)!].filter(id => publicIds.has(id)),
      exactCount: index.exact.get(c.id)?.size ?? 0,
      inclusiveCount: index.inclusive.get(c.id)!.size,
    })),
  };
}
