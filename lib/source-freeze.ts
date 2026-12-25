import fs from "node:fs";
import path from "node:path";
import { sourceKey } from "./source-fingerprint";
import { EXTERNAL_CONTENT_DIR } from "./sources"; // relative: also loaded by scripts

/**
 * The last good copy of each customer's fetched sources, so one customer's mistake can't stop every
 * customer's deploy (scripts/sync-sources.ts).
 *
 * After a build's sources pass the config check, each customer's `external-content/<customer>/` is
 * copied to `.next/cache/content-sources-good/<customer>/`. Vercel keeps `.next/cache` from one build
 * to the next. When a later build finds a customer's source unreachable or their config broken, that
 * customer alone is frozen: their folder is replaced with the last good copy and the rest deploy as
 * usual. Without a good copy (first build, cache cleared) the build stops, as before.
 *
 * Only GitHub sources are copied: `self` and `dir:` sources are part of the platform's own commit.
 * For those, only the course and site names they had are kept (`.local-names.json` next to the
 * copies), to tell who had a name first.
 */
export const GOOD_SOURCES_DIR = path.join(".next", "cache", "content-sources-good");
const META = ".snapshot.json";
// Customer ids are slugs, so no customer folder can have this name.
const LOCAL_NAMES = ".local-names.json";

export type SnapshotMeta = { savedAt: string; commits: string[] };

function liveDir(projectRoot: string, customer: string): string {
  return path.join(projectRoot, EXTERNAL_CONTENT_DIR, customer);
}

function goodDir(projectRoot: string, customer: string): string {
  return path.join(projectRoot, GOOD_SOURCES_DIR, customer);
}

/** The last good copy's metadata, or null when there is none. */
export function readGoodSnapshot(projectRoot: string, customer: string): SnapshotMeta | null {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(goodDir(projectRoot, customer), META), "utf8")) as Partial<SnapshotMeta>;
    if (typeof meta.savedAt !== "string" || !Array.isArray(meta.commits)) return null;
    return { savedAt: meta.savedAt, commits: meta.commits.map(String) };
  } catch {
    return null;
  }
}

/** Whether the customer's last good copy has this file (its path under `external-content/<customer>/`). */
export function goodSnapshotHas(projectRoot: string, customer: string, file: string): boolean {
  return readGoodSnapshot(projectRoot, customer) !== null && fs.existsSync(path.join(goodDir(projectRoot, customer), file));
}

/** No copy at all, not even one that can't be used: no build has had this customer's fetched sources yet. */
export function neverHadGoodSnapshot(projectRoot: string, customer: string): boolean {
  const dir = goodDir(projectRoot, customer);
  return !fs.existsSync(dir) && !fs.existsSync(`${dir}.tmp`);
}

/** The names ("sites/shop") of each customer's `self` and `dir:` sources, in the last build that went on. */
export function readLocalNames(projectRoot: string): Map<string, string[]> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectRoot, GOOD_SOURCES_DIR, LOCAL_NAMES), "utf8")) as Record<string, unknown>;
    return new Map(Object.entries(raw).flatMap(([id, names]) => (Array.isArray(names) ? [[id, names.map(String)] as const] : [])));
  } catch {
    return new Map();
  }
}

/** Keeps them; list every customer with such a source, also one that has no course or site there. */
export function saveLocalNames(projectRoot: string, names: Map<string, string[]>): void {
  const file = path.join(projectRoot, GOOD_SOURCES_DIR, LOCAL_NAMES);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(names)) + "\n");
}

/**
 * Whether this repository and `path:` were last built under an `id` that sources.yaml no longer
 * lists (`listed`): a customer whose `id` was renamed, not a new one. While a listed customer's copy
 * has them too, they are shared (or the rename has been built since), so whoever else names them is new.
 */
export function goodSnapshotHasRenamedRepo(projectRoot: string, listed: string[], repo: string, sourcePath = ""): boolean {
  let ids: string[];
  try {
    ids = fs.readdirSync(path.join(projectRoot, GOOD_SOURCES_DIR));
  } catch {
    return false;
  }
  const name = sourceKey(repo).split("@")[0]; // any branch
  const holders = ids.filter((id) =>
    readGoodSnapshot(projectRoot, id)?.commits.some((line) => {
      // "<source id>:<owner/repo>@<ref>=<sha>:<path>"
      const [, key = "", ...rest] = line.split(":");
      return key.startsWith(`${name}@`) && rest.join(":") === sourcePath;
    })
  );
  return holders.length > 0 && !holders.some((id) => listed.includes(id));
}

/**
 * Keeps this build's copy of a customer's sources as their last good one. `commits`: the sources'
 * commits ("owner/repo@ref=sha"); the same commits as the copy already kept skip the copy.
 */
export function saveGoodSnapshot(projectRoot: string, customer: string, commits: string[], now: Date = new Date()): "saved" | "unchanged" | "nothing" {
  const from = liveDir(projectRoot, customer);
  const to = goodDir(projectRoot, customer);
  const sorted = [...commits].sort();
  if (!fs.existsSync(from)) {
    fs.rmSync(to, { recursive: true, force: true });
    return "nothing";
  }
  const prev = readGoodSnapshot(projectRoot, customer);
  if (prev && prev.commits.join("\n") === sorted.join("\n")) return "unchanged";
  const tmp = `${to}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.cpSync(from, tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, META), JSON.stringify({ savedAt: now.toISOString(), commits: sorted } satisfies SnapshotMeta) + "\n");
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(tmp, to);
  return "saved";
}

/** Puts a customer's last good copy in place of this build's sources; null when there is none. */
export function restoreGoodSnapshot(projectRoot: string, customer: string): SnapshotMeta | null {
  const meta = readGoodSnapshot(projectRoot, customer);
  if (!meta) return null;
  const to = liveDir(projectRoot, customer);
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(goodDir(projectRoot, customer), to, { recursive: true });
  fs.rmSync(path.join(to, META), { force: true });
  return meta;
}
