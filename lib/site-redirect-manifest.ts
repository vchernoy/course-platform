import fs from "node:fs";
import path from "node:path";

// Standalone because next.config loads this before project path aliases are available.
export const SITE_REDIRECTS = "generated/site-redirects.json";
type Move = { source: string; destination: string };

function readMoves(): Move[] {
  const file = path.join(/*turbopackIgnore: true*/ process.cwd(), SITE_REDIRECTS);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

export function sitePageRedirects(moves = readMoves()) {
  return moves.flatMap(({ source, destination }) => [
    { source, destination, permanent: false },
    { source: source + "/opengraph-image", destination: destination + "/opengraph-image", permanent: false },
  ]);
}

export function legacyInputPath(pathname: string, moves = readMoves()) {
  const candidates = moves.filter(({ destination }) => destination === pathname);
  // Multiple aliases can have incompatible input schemas. Never guess which one to import.
  return candidates.length === 1 ? candidates[0]!.source : undefined;
}

export const SITE_MOUNTS = "generated/site-mounts.json";

export type SiteMounts = {
  routes: Record<string, string>;
  languages: Record<string, Record<string, string>>;
  /** Addresses of a section that this build couldn't publish → the pages' own (lib/build-site-mounts.ts). */
  moved?: Record<string, string>;
};

export function readSiteMounts(): SiteMounts {
  const file = path.join(/*turbopackIgnore: true*/ process.cwd(), SITE_MOUNTS);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { routes: {}, languages: {} };
}

/** Keep the existing OG endpoints. Only redirect the mounted pages and the old /index alias. */
export function siteMountRedirects(routes: Record<string, string>) {
  return Object.entries(routes).flatMap(([source, destination]) => {
    const aliases = source.split("/").length === 3 ? [source, source + "/index"] : [source];
    const moves = aliases.map((source) => ({ source, destination, permanent: false }));
    // The feed goes with the section's home page (/s/<site>/<section>), whichever page file that is.
    if (destination.split("/").length === 4) {
      const site = source.split("/").slice(0, 3).join("/");
      moves.push({ source: site + "/feed.xml", destination: destination + "/feed.xml", permanent: false });
    }
    return moves;
  });
}

/** A section that isn't published in this build: its pages and its feed are at the site's own address. */
export function unpublishedMountRedirects(moved: Record<string, string> = {}) {
  return Object.entries(moved).flatMap(([source, destination]) => {
    const moves = [{ source, destination, permanent: false }];
    // The section's root, as in siteMountRedirects.
    if (source.split("/").length === 4) {
      const site = destination.split("/").slice(0, 3).join("/");
      moves.push({ source: source + "/feed.xml", destination: site + "/feed.xml", permanent: false });
    }
    return moves;
  });
}
