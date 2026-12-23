import fs from "node:fs";
import path from "node:path";

/** The only folders of a source the platform reads (see lib/content-roots.ts). */
export const PLATFORM_FOLDERS = ["config", "content"] as const;

/** Relative paths of all symlinks under `dir`; none is followed. They could point into another customer's files. */
export function findSymlinks(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) out.push(path.relative(base, p));
    else if (d.isDirectory()) out.push(...findSymlinks(p, base));
  }
  return out;
}

/** The symlinks in a source's `config/` and `content/`, or in place of them. */
export function platformSymlinks(root: string): string[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => (PLATFORM_FOLDERS as readonly string[]).includes(d.name))
    .flatMap((d) => (d.isSymbolicLink() ? [d.name] : d.isDirectory() ? findSymlinks(path.join(root, d.name), root) : []));
}

/**
 * After cloning a source, delete everything except `<path>/config` and `<path>/content`. Anything else
 * in the repository (README, scripts, raw exports with personal data such as imports/…) then never
 * reaches the build folder, so it can't be bundled into a deployment or served by mistake.
 *
 * A symlink among the rest is deleted, never what it points to. One in `config/` or `content/`, or in
 * place of them, stays for the caller to refuse ({@link findSymlinks}).
 */
export function keepOnlyPlatformFolders(cloneDir: string, sourcePath?: string): void {
  const keep = new Set(
    PLATFORM_FOLDERS.map((f) => path.normalize(path.join(sourcePath ?? "", f)))
  );
  const prune = (dir: string, rel: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = path.normalize(path.join(rel, entry.name));
      const child = path.join(dir, entry.name);
      if (keep.has(childRel)) continue;
      // Descend only into folders on the way to a kept folder (the source's `path:` prefix).
      const leadsToKept = entry.isDirectory() && !entry.isSymbolicLink() && [...keep].some((k) => k.startsWith(childRel + path.sep));
      if (leadsToKept) prune(child, childRel);
      else fs.rmSync(child, { recursive: true, force: true });
    }
  };
  prune(cloneDir, "");
}
