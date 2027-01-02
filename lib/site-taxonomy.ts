/** Server-only adapters for the data model. No route or React props expose the private graph. */
import fs from "node:fs";
import path from "node:path";
import { isAlias, isMap, isPair, isScalar, isSeq } from "yaml";
import { assertNoCrossSourceLink, containedFileRealPath, siteDir, readContentFile } from "@/lib/content-roots";
import { parseYaml, parseYamlDocument } from "@/lib/parse-yaml";
import { isSafeSlug } from "@/lib/slug";
import { admitSiteArticleRow } from "@/lib/site-article-row";
import { outsideCanonical } from "@/lib/site-canonical";
import { loadSite, sitePageFilePath, sitePageLanguage, type SiteMeta } from "@/lib/sites";
import {
  buildTopicIndex, parseTopicAssignment, parseTopicGraph, publicTopicPayload, redundantTopics, TOPIC_LIMITS,
  TopicValidationError, type PublicTopicPayload, type TopicGraph, type TopicLocale,
} from "@/lib/topic-taxonomy";

export type TaxonomyDiagnostic = { level: "error" | "warning"; file: "site.yaml" | "taxonomy.yaml"; message: string };
export type SiteTaxonomy =
  | { kind: "absent"; diagnostics: readonly TaxonomyDiagnostic[] }
  | { kind: "invalid"; diagnostics: readonly TaxonomyDiagnostic[] }
  | { kind: "ready"; graph: TopicGraph; assignments: ReadonlyMap<string, readonly string[]>; diagnostics: readonly TaxonomyDiagnostic[] };

/** Diagnostics never echo YAML values, private labels, IDs, page slugs or absolute file paths. */
function validationMessage(error: unknown, fallback: string): string {
  return error instanceof TopicValidationError ? error.message : fallback;
}

export function parseTopicYaml(text: string): TopicGraph {
  const invalid = (msg: string): never => { throw new TopicValidationError(msg); };
  if (Buffer.byteLength(text) > TOPIC_LIMITS.bytes) invalid("taxonomy file exceeds byte limit");
  // The parser detects duplicate keys. Never convert aliases or anchors to JS.
  const doc = parseYamlDocument(text, { uniqueKeys: true, merge: false, strict: true });
  if (doc.errors.length || doc.warnings.length) invalid("invalid taxonomy YAML");
  let count = 0;
  const visit = (node: unknown, depth: number) => {
    if (node === null) return;
    if (++count > 100_000 || depth > 20) invalid("taxonomy YAML structure exceeds limit");
    if (isAlias(node) || (typeof node === "object" && node && ("anchor" in node || ("tag" in node && node.tag !== undefined)))) {
      invalid("taxonomy YAML aliases, anchors and custom tags are not allowed");
    }
    if (isMap(node) || isSeq(node)) {
      for (const child of node.items) visit(child, depth + 1);
    } else if (isPair(node)) {
      if (!isScalar(node.key) || typeof node.key.value !== "string" || node.key.value === "<<") invalid("taxonomy YAML keys must be strings, without merges");
      visit(node.key, depth + 1);
      visit(node.value, depth + 1);
    }
  };
  visit(doc.contents, 1);
  return parseTopicGraph(doc.toJS({ maxAliasCount: 0 }));
}

/** Bounded read, never follows a taxonomy-file symlink (even within the tenant). */
function readOptionalTopicYaml(dir: string): string | undefined {
  const file = path.join(/*turbopackIgnore: true*/ dir, "taxonomy.yaml");
  assertNoCrossSourceLink(file);
  let fd: number;
  try {
    fd = fs.openSync(/*turbopackIgnore: true*/ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      // A dangling symlink is invalid, not an absent vocabulary.
      try { fs.lstatSync(/*turbopackIgnore: true*/ file); }
      catch (statError) { if ((statError as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw statError; }
    }
    throw e;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > TOPIC_LIMITS.bytes) throw new TopicValidationError("taxonomy file is not regular or exceeds byte limit");
    // Check the actual bytes too: a growing/replaced file cannot cause an unbounded read.
    const buffer = Buffer.alloc(Math.min(TOPIC_LIMITS.bytes + 1, stat.size + 1));
    let length = 0;
    while (length < buffer.length) {
      const n = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!n) break;
      length += n;
    }
    const statAfter = fs.fstatSync(fd);
    const entry = fs.lstatSync(/*turbopackIgnore: true*/ file);
    if (!entry.isFile() || entry.dev !== stat.dev || entry.ino !== stat.ino ||
        length !== stat.size || statAfter.size !== stat.size || statAfter.mtimeMs !== stat.mtimeMs || statAfter.ctimeMs !== stat.ctimeMs) {
      throw new TopicValidationError("taxonomy file changed during read");
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Load only for an editor/content-check or for server projection. Ordinary loadSite keeps
 * taxonomy out of its validated SiteMeta. Never cache a previous good graph on error.
 */
export function loadSiteTaxonomy(siteSlug: string, site?: SiteMeta): SiteTaxonomy {
  const diagnostics: TaxonomyDiagnostic[] = [];
  function invalid(file: TaxonomyDiagnostic["file"], error: unknown, fallback: string): SiteTaxonomy {
    return { kind: "invalid", diagnostics: [...diagnostics, { level: "error", file, message: validationMessage(error, fallback) }] };
  }
  let dir: string;
  let meta: SiteMeta;
  let raw: { pages?: Record<string, unknown>; articleNavigation?: { taxonomy?: unknown } };
  try {
    const found = siteDir(siteSlug);
    if (!found) return invalid("site.yaml", null, "taxonomy site is missing");
    dir = found;
    meta = site ?? loadSite(siteSlug);
    raw = parseYaml(readContentFile(path.join(/*turbopackIgnore: true*/ dir, "site.yaml")));
  } catch (e) {
    return invalid("site.yaml", e, "cannot read site settings for topic discovery");
  }
  if (raw?.articleNavigation?.taxonomy !== undefined && typeof raw.articleNavigation.taxonomy !== "boolean") {
    return invalid("site.yaml", null, "articleNavigation.taxonomy must be a boolean");
  }
  const authored = Object.entries(raw?.pages ?? {}).filter(([, settings]) =>
    settings && typeof settings === "object" && Object.hasOwn(settings, "topics"));
  let graph: TopicGraph;
  try {
    const text = readOptionalTopicYaml(dir);
    if (text === undefined) return authored.length
      ? invalid("site.yaml", null, "topics require taxonomy.yaml")
      : { kind: "absent", diagnostics };
    graph = parseTopicYaml(text);
  } catch (e) {
    return invalid("taxonomy.yaml", e, "cannot safely parse taxonomy.yaml");
  }

  const assignments = new Map<string, readonly string[]>();
  const declared = new Set(meta.articleNavigation?.pages ?? []);
  try {
    if (authored.length > TOPIC_LIMITS.rows) throw new TopicValidationError("topic assignment limit exceeded");
    for (const [i, [page, settings]] of authored.entries()) {
      if (!declared.has(page) || !isSafeSlug(page) ||
          !containedFileRealPath(sitePageFilePath(siteSlug, page), dir)) {
        throw new TopicValidationError(`topic assignment[${i}] must name a source-present declared article`);
      }
      const ids = parseTopicAssignment(graph, (settings as Record<string, unknown>).topics);
      assignments.set(page, ids);
      if (redundantTopics(graph, ids).length) diagnostics.push({
        level: "warning", file: "site.yaml", message: `topic assignment[${i}] includes an ancestor and its descendant; consider a more specific tag`,
      });
    }
  } catch (e) {
    return invalid("site.yaml", e, "invalid article topic assignment");
  }
  return { kind: "ready", graph, assignments, diagnostics };
}

/**
 * Server-only projection for the public index. The caller supplies the actual
 * ArticleRow candidates from the current site's index, not arbitrary site pages or client data.
 * Re-resolve/re-check the same admission boundary and source, and deduplicate canonical rows.
 * No cached vocabulary or permission-dependent client output.
 */
export function loadPublicSiteTopics(
  siteSlug: string, candidates: readonly string[], locale: TopicLocale, nowMs = Date.now(),
  report?: (diagnostic: TaxonomyDiagnostic) => void,
): PublicTopicPayload | null {
  // Optional server/editor diagnostics only, never part of the public payload.
  const notify = (diagnostic: TaxonomyDiagnostic) => {
    try { report?.(diagnostic); } catch { /* diagnostics must not disable ordinary pages */ }
  };
  const fail = (message: string): null => {
    notify({ level: "error", file: "taxonomy.yaml", message });
    return null;
  };
  if (candidates.length > TOPIC_LIMITS.rows) return fail("article candidate limit exceeded");
  if (locale !== "en" && locale !== "ru") return null;
  try {
    const meta = loadSite(siteSlug);
    const data = loadSiteTaxonomy(siteSlug, meta);
    for (const diagnostic of data.diagnostics) notify(diagnostic);
    if (data.kind !== "ready") return null;
    const rows = new Map<string, readonly string[]>();
    const dir = siteDir(siteSlug);
    if (!dir) return null;
    const declared = new Set(meta.articleNavigation?.pages ?? []);
    for (const page of new Set(candidates)) {
      const target = admitSiteArticleRow(siteSlug, meta, page, nowMs, target =>
        target.siteSlug === siteSlug && declared.has(target.page) &&
        Boolean(containedFileRealPath(sitePageFilePath(siteSlug, target.page), dir)) &&
        !outsideCanonical(siteSlug, target.page, target.site) &&
        sitePageLanguage(target.site, target.page) === locale
      );
      if (!target) continue;
      rows.set(target.page, data.assignments.get(target.page) ?? []);
    }
    const eligible = [...rows].map(([id, topics]) => ({ id, topics }));
    return publicTopicPayload(buildTopicIndex(data.graph, eligible), locale);
  } catch (e) {
    // Invalid/bounded-out discovery never blocks ordinary rendering.
    return fail(validationMessage(e, "cannot safely project article topics"));
  }
}
