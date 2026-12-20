import fs from "node:fs";
import type { ModuleEntry } from "@vchernoy/calc";
import path from "node:path";
import { ACTIVE_DOCUMENT_MAX_BYTES } from "./active-document";
import { renderActiveWithDataset, renderActiveWithModules, type ActiveRenderResult } from "./active-render";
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
function publicReader(dir: string) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Expected a real directory");
  let remaining = ACTIVE_DOCUMENT_MAX_BYTES;
  return (filename: string): string => {
    const file = path.join(dir, filename);
    if (!fs.lstatSync(file).isFile()) throw new Error("Expected a regular file");
    const real = containedFileRealPath(file, dir);
    if (!real) throw new Error("Dataset outside site");
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > remaining) throw new Error("Invalid dataset size");
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const n = fs.readSync(fd, buffer, size, buffer.length - size, size);
        if (!n) break;
        size += n;
      }
      if (size !== stat.size) throw new Error("Dataset changed while reading");
      remaining -= size;
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
    } finally {
      fs.closeSync(fd);
    }
  };
}

/** The caller authorizes the page and supplies its site slug. Every field in
 * that site's public-data directory may be embedded in the browser. */
export function renderSiteDataset(siteSlug: string, source: string, name: string): ActiveRenderResult {
  if (!isSiteDatasetName(name)) {
    return { ok: false, error: "Expected a public dataset name such as market.", messages: [] };
  }
  try {
    const read = publicReader(path.join(ownerFolder({ collection: "sites", slug: siteSlug }), "public-data"));
    return renderActiveWithDataset(source, name, parseDataset(read(name + ".json")));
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
function bundleReader(owner: DocumentOwner, name: string) {
  const folder = ownerFolder(owner);
  const content = path.dirname(path.dirname(folder));
  const base = path.join(content, "public-modules");
  if (!fs.lstatSync(base).isDirectory()) throw new Error("Expected a real public-modules directory");
  const dir = path.join(base, name);
  const read = publicReader(dir);
  // A nested registered source may itself own a subtree. Never share across that boundary.
  const root = fs.realpathSync(path.dirname(content));
  const ownerPath = fs.realpathSync(folder);
  const bundlePath = fs.realpathSync(dir);
  for (const other of contentRoots()) {
    const candidate = fs.realpathSync(other.dir);
    if (candidate !== root && isPathInside(candidate, root) &&
        (isPathInside(ownerPath, candidate) || isPathInside(bundlePath, candidate))) {
      throw new Error("Overlapping content sources");
    }
  }
  return read;
}

function validGrants(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64 &&
    value.every((s) => typeof s === "string" && isSafeSlug(s)) && new Set(value).size === value.length;
}

function bundleEntries(owner: DocumentOwner, name: string): ModuleEntry[] {
  const read = bundleReader(owner, name);
  const manifest = parseDataset(read("manifest.json"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      Object.keys(manifest).some((key) => !["sites", "offerings", "modules"].includes(key))) {
    throw new Error("Invalid manifest");
  }
  const { sites, offerings = [], modules } = manifest as Record<string, unknown>;
  if (!validGrants(sites) || !validGrants(offerings) ||
      !(owner.collection === "sites" ? sites : offerings).includes(owner.slug)) {
    throw new Error("Bundle not allowed");
  }
  if (!Array.isArray(modules) || !modules.length || modules.length > 8) throw new Error("Invalid module list");
  const seen = new Set<string>();
  return modules.map((entry): ModuleEntry => {
    if (!exactPair(entry, "kind", "name")) throw new Error("Invalid module entry");
    const { name, kind } = entry;
    if (!isSiteDatasetName(name) || seen.has(name)) throw new Error("Invalid module name");
    seen.add(name);
    if (kind === "value" && name !== "manifest") return { name, kind, value: parseDataset(read(name + ".json")) };
    if (kind === "calc") return { name, kind, source: read(name + ".calc") };
    throw new Error("Invalid module file");
  });
}

/** Every selected file, including helper source, is public. Always re-check the allowlist before cache lookup. */
export function renderPublicBundle(owner: DocumentOwner, source: string, name: string): ActiveRenderResult {
  if (!isSiteDatasetName(name)) {
    return { ok: false, error: "Expected a public module bundle name such as tax2026.", messages: [] };
  }
  try {
    return renderActiveWithModules(source, bundleEntries(owner, name), owner.collection === "sites" ? "cache" : "no-store");
  } catch {
    // Do not reveal whether another document has a matching bundle, or any contents of a malformed file.
    return { ok: false, error: `Cannot load public module bundle "${name}" for this ${owner.collection === "sites" ? "site" : "offering"}. Check the manifest and files.`, messages: [] };
  }
}
