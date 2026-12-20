import fs from "node:fs";
import path from "node:path";
import { ACTIVE_DOCUMENT_MAX_BYTES } from "./active-document";
import { renderActiveWithDataset, type ActiveRenderResult } from "./active-render";
import { containedFileRealPath, siteDir } from "./content-roots";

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

function readDataset(siteSlug: string, name: string): unknown {
  const site = siteDir(siteSlug);
  if (!site) throw new Error("Unknown site");
  const dir = path.join(site, "public-data");
  // Reject aliases even between two sites of the same customer. Configured
  // source roots themselves can live under a symlink (e.g. /tmp on macOS).
  const sites = path.dirname(site);
  for (const folder of [path.dirname(sites), sites, site, dir]) {
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("Expected a real directory");
  }
  const file = path.join(dir, name + ".json");
  if (!fs.lstatSync(file).isFile()) throw new Error("Expected a regular file");
  const real = containedFileRealPath(file, dir);
  if (!real) throw new Error("Dataset outside site");
  const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > ACTIVE_DOCUMENT_MAX_BYTES) throw new Error("Invalid dataset size");
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const n = fs.readSync(fd, buffer, size, buffer.length - size, size);
      if (!n) break;
      size += n;
    }
    if (size !== stat.size) throw new Error("Dataset changed while reading");
    return parseDataset(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } finally {
    fs.closeSync(fd);
  }
}

/** The caller authorizes the page and supplies its site slug. Every field in
 * that site's public-data directory may be embedded in the browser. */
export function renderSiteDataset(siteSlug: string, source: string, name: string): ActiveRenderResult {
  if (!isSiteDatasetName(name)) {
    return { ok: false, error: "Expected a public dataset name such as market.", messages: [] };
  }
  try {
    return renderActiveWithDataset(source, name, readDataset(siteSlug, name));
  } catch {
    // Never expose filesystem paths, source names or fragments of malformed JSON.
    return {
      ok: false,
      error: `Cannot load public-data/${name}.json for this site. Use a regular UTF-8 JSON file up to 128 KiB with unique keys and no symlinks.`,
      messages: [],
    };
  }
}
