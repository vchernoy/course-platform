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
