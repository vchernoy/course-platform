/**
 * Clone every GitHub source listed in config/sources.yaml into external-content/<customer>/<source>/.
 *
 * Runs as the npm `prebuild` script (and `npm run sync:sources`). Private repos name an environment
 * variable that holds a read-only GitHub token (`tokenEnv:`); public repos need none.
 *
 * Only `config/` and `content/` of each clone are kept (under the source's `path:` if set); every
 * other file is deleted right after cloning, so it is never part of a build.
 *
 * Strict mode (on Vercel, or SOURCES_STRICT=1): a source that cannot be fetched never silently drops
 * a customer's students or courses. That customer is frozen at their last good sources (from the
 * previous build, lib/source-freeze.ts) and everyone else deploys; without a good copy the build fails.
 * Otherwise (local dev, CI): such sources are skipped with a warning.
 *
 * A customer whose config files have mistakes is frozen the same way (in any mode), so one customer's
 * mistake doesn't stop every customer's deploy. A course's `salesPage` that is broken or gone is only
 * logged: it freezes nobody and stops nothing.
 *
 * See docs/content-sources.md.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { checkCustomerConfig, missingSalesPages } from "../lib/config-check";
import { keepOnlyPlatformFolders } from "../lib/source-prune";
import { EXTERNAL_CONTENT_DIR, githubCloneDir, loadSourcesConfig, sourceRootDir } from "../lib/sources";
import { BUILD_INFO_FILE, sourceKey, sourcesFingerprint } from "../lib/source-fingerprint";
import { restoreGoodSnapshot, saveGoodSnapshot } from "../lib/source-freeze";
import { sendAlert } from "../lib/alerts";

const projectRoot = process.cwd();
// Load .env, .env.local, .env.production[.local] the same way `next build` does, so tokens and
// SOURCES_STRICT set there apply here too (this script runs before Next.js loads them).
loadEnvConfig(projectRoot, process.env.NODE_ENV === "development", { info: () => {}, error: console.error });
const strict = process.env.VERCEL === "1" || process.env.SOURCES_STRICT === "1";

function log(msg: string) {
  console.log(`[content-sources] ${msg}`);
}

let config;
try {
  config = loadSourcesConfig(projectRoot);
} catch (e) {
  console.error(`[content-sources] ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

/** GitHub sources that couldn't be fetched, per customer (a good copy can stand in for them). */
const problems = new Map<string, string[]>();
/** Other sources (`dir:`) that are missing: no copy can stand in for them. */
const localProblems: string[] = [];
/** Commits of each customer's GitHub sources ("owner/repo@ref=sha"), for their good copy. */
const commitsOf = new Map<string, string[]>();

/** Commit each cloned repository/branch was at, for the build fingerprint (see lib/source-fingerprint.ts). */
const cloned: { repo: string; ref?: string; sha: string | null }[] = [];

function clone(repo: string, ref: string | undefined, token: string | undefined, target: string): string {
  const args: string[] = [];
  let secret: string | undefined;
  if (token) {
    // Pass the token as an HTTP header for this one command, so it never lands in the clone URL,
    // the saved git config, or error output that echoes the URL.
    secret = Buffer.from(`x-access-token:${token}`).toString("base64");
    args.push("-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${secret}`);
  }
  args.push("clone", "--depth", "1", "--quiet", ...(ref ? ["--branch", ref] : []), `https://github.com/${repo}.git`, target);
  try {
    execFileSync("git", args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (e) {
    const stderr = e && typeof e === "object" && "stderr" in e ? String((e as { stderr: unknown }).stderr) : String(e);
    let clean = stderr;
    for (const t of [token, secret]) if (t) clean = clean.split(t).join("***");
    throw new Error(`git clone failed: ${clean.trim()}`);
  }
  const sha = execFileSync("git", ["-C", target, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  fs.rmSync(path.join(target, ".git"), { recursive: true, force: true });
  const links = findSymlinks(target);
  if (links.length) {
    fs.rmSync(target, { recursive: true, force: true });
    throw new Error(
      `repository contains symlinks, which are not allowed in content sources: ${links.slice(0, 5).join(", ")}` +
        (links.length > 5 ? ` (+${links.length - 5} more)` : "")
    );
  }
  return sha;
}

/** Relative paths of all symlinks under `dir`. Symlinks could point into another customer's files. */
function findSymlinks(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) out.push(path.relative(base, p));
    else if (d.isDirectory()) out.push(...findSymlinks(p, base));
  }
  return out;
}

function describe(root: string): string {
  const has = (p: string) => fs.existsSync(path.join(root, p));
  const count = (p: string) =>
    has(p) ? fs.readdirSync(path.join(root, p), { withFileTypes: true }).filter((d) => d.isDirectory()).length : 0;
  const parts = [
    has("config/students.yaml") && "students",
    has("config/admins.yaml") && "admins",
    count("content/offerings") && `${count("content/offerings")} offering(s)`,
    count("content/sites") && `${count("content/sites")} site(s)`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing (no config/ or content/)";
}

fs.rmSync(path.join(projectRoot, EXTERNAL_CONTENT_DIR), { recursive: true, force: true });

for (const customer of config.customers) {
  for (const source of customer.sources) {
    const label = `${customer.id}/${source.id}`;
    try {
      if (source.type === "github") {
        const token = source.tokenEnv ? process.env[source.tokenEnv]?.trim() : undefined;
        if (source.tokenEnv && !token) {
          throw new Error(`environment variable ${source.tokenEnv} (token for ${source.repo}) is not set`);
        }
        const target = githubCloneDir(projectRoot, customer.id, source.id);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const sha = clone(source.repo, source.ref, token, target);
        cloned.push({ repo: source.repo, ref: source.ref, sha });
        // The layout too (id and path), so a good copy is replaced when only sources.yaml changed.
        commitsOf.set(customer.id, [...(commitsOf.get(customer.id) ?? []), `${source.id}:${sourceKey(source.repo, source.ref)}=${sha}:${source.path ?? ""}`]);
        // Only config/ and content/ are used; drop the rest (e.g. raw exports with personal data).
        keepOnlyPlatformFolders(target, source.path);
      }
      const root = sourceRootDir(projectRoot, customer.id, source);
      if (!fs.existsSync(root)) {
        throw new Error(`folder ${path.relative(projectRoot, root) || "."} does not exist`);
      }
      const where = source.type === "github" ? `${source.repo}${source.ref ? `@${source.ref}` : ""}` : source.type;
      log(`${label} (${where}${source.path ? `, path ${source.path}` : ""}): ${describe(root)}`);
    } catch (e) {
      // A source that couldn't be fetched counts as "missing" in the fingerprint, so this build never
      // looks up to date (the scheduled check keeps retrying until a build has every source).
      if (source.type === "github" && !cloned.some((c) => c.repo === source.repo && c.ref === source.ref)) {
        cloned.push({ repo: source.repo, ref: source.ref, sha: null });
      }
      const msg = `${label}: ${e instanceof Error ? e.message : String(e)}`;
      if (source.type === "github") problems.set(customer.id, [...(problems.get(customer.id) ?? []), msg]);
      else localProblems.push(msg);
      console[strict ? "error" : "warn"](`[content-sources] ${strict ? "ERROR" : "skipping"} ${msg}`);
    }
  }
}

// Check each customer's admins, students, discounts and referral settings now: the site reads them at
// request time, and one bad entry would break the admin (or checkout) on the live site. See
// lib/config-check.ts. A customer with a source that couldn't be fetched (strict mode) or with a
// config mistake is frozen at their last good sources; everyone else deploys. Without a good copy,
// the build stops and the last good deploy stays live, as before.
const fatal: string[] = strict ? [...localProblems] : [];
const frozen: string[] = [];
const salesPagesGone: string[] = [];
/** A sales page that is gone costs its course a link, so nothing is frozen for it: enrollments must go live. */
const logMissingSalesPages = (customer: string): boolean => {
  const gone = missingSalesPages(customer);
  for (const p of gone) console.error(`[content-sources] ERROR ${p}; the build continues`);
  return gone.length > 0;
};
for (const c of config.customers) {
  const fetchProblems = strict ? (problems.get(c.id) ?? []) : [];
  const configProblems = checkCustomerConfig(c.id);
  if (!fetchProblems.length && !configProblems.length) {
    if (logMissingSalesPages(c.id)) salesPagesGone.push(c.id);
    try {
      saveGoodSnapshot(projectRoot, c.id, commitsOf.get(c.id) ?? []);
    } catch (e) {
      console.warn(`[content-sources] ${c.id}: could not keep a good copy of the sources: ${e instanceof Error ? e.message : String(e)}`);
    }
    continue;
  }
  for (const p of configProblems) console.error(`[content-sources] ERROR ${p}`);
  let restored = restoreGoodSnapshot(projectRoot, c.id);
  // The copy must have every GitHub source as sources.yaml lays them out now: a missing root would
  // pass the check (absent files are allowed) and deploy without that source's students or courses.
  const missing = restored ? c.sources.filter((src) => src.type === "github" && !fs.existsSync(sourceRootDir(projectRoot, c.id, src))) : [];
  if (missing.length) {
    console.error(`[content-sources] ERROR ${c.id}: the last good copy has no ${missing.map((m) => m.id).join(", ")} (sources.yaml changed since); it can't stand in.`);
    restored = null;
  }
  const after = restored ? checkCustomerConfig(c.id) : [];
  if (restored && !after.length) {
    frozen.push(c.id);
    logMissingSalesPages(c.id); // the "frozen" alert is enough
    console.error(
      `[content-sources] ERROR ${c.id}: ${fetchProblems.length ? `${fetchProblems.length} source(s) failed` : `${configProblems.length} config file(s) have mistakes`}; ` +
        `this customer keeps the sources of ${restored.savedAt} and everyone else deploys. Fix them in the customer's repo.`
    );
    continue;
  }
  for (const p of after) console.error(`[content-sources] ERROR ${p} (in the last good copy, too)`);
  fatal.push(...fetchProblems, ...configProblems);
}

// Publish which commits this build used (no repository names: only a hash), for the scheduled
// redeploy check (.github/workflows/redeploy-on-source-change.yml). A source that couldn't be fetched
// is "missing", so the check keeps retrying; a source with a config mistake has its real commit, so
// the next commit (the fix) deploys.
fs.mkdirSync(path.dirname(path.join(projectRoot, BUILD_INFO_FILE)), { recursive: true });
fs.writeFileSync(
  path.join(projectRoot, BUILD_INFO_FILE),
  JSON.stringify({ sources: sourcesFingerprint(cloned), builtAt: new Date().toISOString() }) + "\n"
);

if (fatal.length) {
  console.error(`[content-sources] ${fatal.length} problem(s) and no good copy of those sources from an earlier build; stopping the build.`);
  process.exit(1);
}
log(`config files checked: admins, students, discounts, referrals, groups; offering salesPage links.${frozen.length ? ` Frozen at their last good sources: ${frozen.join(", ")}.` : ""}`);
// The build succeeds, so tell the owner: a frozen customer gets no new students, enrollments or lessons.
if (frozen.length && strict) {
  void sendAlert({
    title: "A customer's sources are frozen at the last good build",
    details: { customers: frozen.join(", "), why: "a source couldn't be fetched or a config file has a mistake; see the build log" },
  });
}
// The page itself answers "not found" now, and only the build log would say so.
if (salesPagesGone.length && strict) {
  void sendAlert({
    title: "A course's sales page is missing",
    details: { customers: salesPagesGone.join(", "), why: "salesPage in offering.yaml names a page or site that is missing or broken; the course's own page is used meanwhile; see the build log" },
  });
}
