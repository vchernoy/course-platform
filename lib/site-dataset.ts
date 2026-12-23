import fs from "node:fs";
import type { ModuleEntry } from "@vchernoy/calc";
import path from "node:path";
import { ACTIVE_DOCUMENT_MAX_BYTES } from "./active-document";
import { renderActiveWithDataset, renderActiveWithModules, type ActiveRenderResult, type CachePolicy } from "./active-render";
import { isSafeSlug } from "./slug";
import { containedFileRealPath, contentRoots, isPathInside, findCollectionItem, type ContentCollection } from "./content-roots";

export function isSiteDatasetName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(name);
}

/** JSON.parse validates syntax but silently replaces duplicate keys. Walk only the
 * braces and complete strings of valid JSON, decoding keys before comparing them. */
function parseDataset(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const scopes: Set<string>[] = [];
  for (const [token] of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"(?:\s*:)?/g)) {
    if (token === "{") scopes.push(new Set());
    else if (token === "}") scopes.pop();
    else if (token.endsWith(":")) {
      const key: string = JSON.parse(token.slice(0, -1));
      const keys = scopes[scopes.length - 1]!;
      if (keys.has(key)) throw new Error("Duplicate public dataset field");
      keys.add(key);
    }
  }
  return value;
}

/** Bound by the server compiler after access checks, never supplied by authored attributes. */
export type DocumentOwner = { collection: ContentCollection; slug: string };

function ownerFolder({ collection, slug }: DocumentOwner): string {
  const owner = findCollectionItem(collection, slug)?.dir;
  if (!owner) throw new Error("Unknown calculator owner");

  // Reject aliases even between two items of the same customer. Configured
  // source roots themselves can live under a symlink (e.g. /tmp on macOS).
  const parent = path.dirname(owner);
  for (const folder of [path.dirname(parent), parent, owner]) {
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("Expected a real directory");
  }
  const marker = collection === "sites" ? "site.yaml" : "offering.yaml";
  if (!fs.lstatSync(path.join(owner, marker)).isFile()) throw new Error("Expected a regular marker");
  return owner;
}

/** A new reader per render. Count the actual bytes of all files including the manifest and any BOM. */
function publicReader(dir: string, budget = { remaining: ACTIVE_DOCUMENT_MAX_BYTES }) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Expected a real directory");
  return (filename: string): string => {
    const file = path.join(dir, filename);
    if (!fs.lstatSync(file).isFile()) throw new Error("Expected a regular file");
    const real = containedFileRealPath(file, dir);
    if (!real) throw new Error("Dataset outside site");
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > budget.remaining) throw new Error("Invalid dataset size");
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const n = fs.readSync(fd, buffer, size, buffer.length - size, size);
        if (!n) break;
        size += n;
      }
      if (size !== stat.size) throw new Error("Dataset changed while reading");
      budget.remaining -= size;
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
    } finally {
      fs.closeSync(fd);
    }
  };
}

/** The caller authorizes the page and supplies its site slug. Every field in
 * that site's public-data directory may be embedded in the browser. */
export function renderSiteDataset(siteSlug: string, source: string, name: string, cachePolicy: CachePolicy = "cache"): ActiveRenderResult {
  if (!isSiteDatasetName(name)) {
    return { ok: false, error: "Expected a public dataset name such as market.", messages: [] };
  }
  try {
    const read = publicReader(path.join(ownerFolder({ collection: "sites", slug: siteSlug }), "public-data"));
    return renderActiveWithDataset(source, name, parseDataset(read(name + ".json")), cachePolicy);
  } catch {
    // Never expose filesystem paths, source names or fragments of malformed JSON.
    return {
      ok: false,
      error: `Cannot load public-data/${name}.json for this site. Use a regular UTF-8 JSON file up to 128 KiB with unique keys and no symlinks.`,
      messages: [],
    };
  }
}

function exactPair(value: unknown, first: string, second: string): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === 2 && Object.hasOwn(value, first) && Object.hasOwn(value, second);
}

/** Resolve strictly from the requesting document's own content root, before reading any public modules. */
function bundleReaders(owner: DocumentOwner) {
  const folder = ownerFolder(owner);
  const content = path.dirname(path.dirname(folder));
  const base = path.join(content, "public-modules");
  if (!fs.lstatSync(base).isDirectory()) throw new Error("Expected a real public-modules directory");
  const budget = { remaining: ACTIVE_DOCUMENT_MAX_BYTES };
  // A nested registered source may itself own a subtree. Never share across that boundary.
  const root = fs.realpathSync(path.dirname(content));
  const ownerPath = fs.realpathSync(folder);
  const nested = contentRoots().map(other => fs.realpathSync(other.dir))
    .filter(candidate => candidate !== root && isPathInside(candidate, root));
  return (name: string) => {
    const dir = path.join(base, name);
    const read = publicReader(dir, budget);
    const bundlePath = fs.realpathSync(dir);
    if (nested.some(candidate => isPathInside(ownerPath, candidate) || isPathInside(bundlePath, candidate))) {
      throw new Error("Overlapping content sources");
    }
    return read;
  };
}

function validGrants(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64 &&
    value.every((s) => typeof s === "string" && isSafeSlug(s)) && new Set(value).size === value.length;
}

const MAX_BUNDLES = 8;
const MAX_MODULES = 8;
const MAX_DEPTH = 4;

function bundleEntries(owner: DocumentOwner, name: string): ModuleEntry[] {
  const reader = bundleReaders(owner);
  // Zero means the bundle is on the active path. A completed subtree stores its
  // height so a second, deeper route to it cannot evade the depth limit.
  const heights = new Map<string, number>();
  const names = new Set<string>();
  const load: (() => ModuleEntry)[] = [];

  function visit(bundle: string, depth: number): number {
    const height = heights.get(bundle);
    if (height === 0 || depth + (height ?? 1) - 1 > MAX_DEPTH) throw new Error("Invalid dependency path");
    if (height !== undefined) return height;
    if (heights.size >= MAX_BUNDLES) throw new Error("Too many bundles");
    heights.set(bundle, 0);

    const read = reader(bundle);
    const manifest = parseDataset(read("manifest.json"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
        Object.keys(manifest).some(key => !["sites", "offerings", "includes", "modules"].includes(key))) {
      throw new Error("Invalid manifest");
    }
    const { sites, offerings = [], includes = [], modules } = manifest as Record<string, unknown>;
    if (!validGrants(sites) || !validGrants(offerings) ||
        !(owner.collection === "sites" ? sites : offerings).includes(owner.slug)) {
      throw new Error("Bundle not allowed");
    }
    if (!Array.isArray(includes) || includes.length >= MAX_BUNDLES ||
        !includes.every(isSiteDatasetName) || new Set(includes).size !== includes.length) {
      throw new Error("Invalid includes");
    }
    if (!Array.isArray(modules) || (!includes.length && !modules.length) || modules.length > MAX_MODULES) {
      throw new Error("Invalid module list");
    }
    let longest = 1;
    for (const child of includes) longest = Math.max(longest, 1 + visit(child, depth + 1));
    if (load.length + modules.length > MAX_MODULES) throw new Error("Too many modules");
    for (const entry of modules) {
      if (!exactPair(entry, "kind", "name")) throw new Error("Invalid module entry");
      const { name, kind } = entry;
      if (!isSiteDatasetName(name) || names.has(name)) throw new Error("Invalid module name");
      names.add(name);
      if (kind === "value" && name !== "manifest") {
        load.push(() => ({ name, kind, value: parseDataset(read(name + ".json")) }));
      } else if (kind === "calc") {
        load.push(() => ({ name, kind, source: read(name + ".calc") }));
      } else throw new Error("Invalid module file");
    }
    heights.set(bundle, longest);
    return longest;
  }

  // Validate every grant and the entire dependency graph before opening any module file.
  visit(name, 1);
  return load.map(read => read());
}

/** Every selected file, including helper source, is public. Always re-check the allowlist before cache lookup. */
export function renderPublicBundle(
  owner: DocumentOwner,
  source: string,
  name: string,
  cachePolicy: CachePolicy = owner.collection === "sites" ? "cache" : "no-store"
): ActiveRenderResult {
  if (!isSiteDatasetName(name)) {
    return { ok: false, error: "Expected a public module bundle name such as tax2026.", messages: [] };
  }
  try {
    return renderActiveWithModules(source, bundleEntries(owner, name), cachePolicy);
  } catch {
    // Do not reveal whether another document has a matching bundle, or any contents of a malformed file.
    return { ok: false, error: `Cannot load public module bundle "${name}" for this ${owner.collection === "sites" ? "site" : "offering"}. Check the manifest and files.`, messages: [] };
  }
}
