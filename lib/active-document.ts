import fs from "node:fs";
import path from "node:path";
import { assertSafeAssetSegments, assertSafeSlug } from "./slug";
import { containedFileRealPath, offeringDir, siteDir } from "./content-roots";

/** Largest ActiveDocument source, in bytes: room for a long multi-year calculator (an ActiveMD
 * calc block is itself capped at 64K characters) plus its Russian prose. */
export const ACTIVE_DOCUMENT_MAX_BYTES = 128 * 1024;
const MAX_BYTES = ACTIVE_DOCUMENT_MAX_BYTES;

/** `EFBIG`, the system's code for "file too large": the content check tells it from a wrong `source`. */
const tooLarge = () => Object.assign(new Error("ActiveDocument must be a file of at most 128 KiB"), { code: "EFBIG" });

/**
 * Read `../assets/<file>.md` from an offering's or site's own assets folder. Server-only; the
 * caller must already have authorized the page. No symlinks inside assets/ (nor assets/ itself),
 * the real path must stay in that folder and its content source, and files are capped at 128 KiB.
 */
function readFromItemAssets(itemDir: string | null, kind: "offering" | "site", source: string): string {
  if (typeof source !== "string" || !source.startsWith("../assets/") || !source.endsWith(".md")) {
    throw new Error("ActiveDocument source must be ../assets/<file>.md");
  }
  const segments = source.slice("../assets/".length).split("/");
  assertSafeAssetSegments(segments);
  if (!itemDir) throw new Error(`ActiveDocument ${kind} is not registered`);
  const assets = path.join(itemDir, "assets");
  // No symlinks from assets/ down. (Symlinked folders *above* the source root, e.g. a dir: source
  // or /tmp on macOS, are fine: containedFileRealPath still pins the file to this source.)
  if (fs.lstatSync(assets).isSymbolicLink()) throw new Error("ActiveDocument symlinks are not allowed");
  let current = assets;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error("ActiveDocument symlinks are not allowed");
  }
  const file = containedFileRealPath(current, assets);
  if (!file) throw new Error(`ActiveDocument source is outside its ${kind} assets`);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("ActiveDocument source must be a regular file");
    if (stat.size > MAX_BYTES) throw tooLarge();
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (size > MAX_BYTES) throw tooLarge();
    return buffer.subarray(0, size).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** `../assets/<file>.md` of an offering (lessons). */
export function readActiveDocument(offeringSlug: string, source: string): string {
  assertSafeSlug("offering", offeringSlug);
  return readFromItemAssets(offeringDir(offeringSlug), "offering", source);
}

/** `../assets/<file>.md` of a site (public/promo pages). */
export function readSiteActiveDocument(siteSlug: string, source: string): string {
  assertSafeSlug("site", siteSlug);
  return readFromItemAssets(siteDir(siteSlug), "site", source);
}
