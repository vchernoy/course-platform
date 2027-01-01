/**
 * Clone every GitHub source listed in config/sources.yaml into external-content/<customer>/<source>/.
 *
 * Runs as the npm `prebuild` script (and `npm run sync:sources`). Private repos name an environment
 * variable that holds a read-only GitHub token (`tokenEnv:`); public repos need none.
 *
 * Only `config/` and `content/` of each clone are kept (under the source's `path:` if set); every
 * other file is deleted right after cloning, so it is never part of a build. A symlink is never
 * followed: among the other files it is deleted like them; in `config/` or `content/` the source
 * counts as one that can't be fetched.
 *
 * Strict mode (on Vercel, or SOURCES_STRICT=1): a source that cannot be fetched never silently drops
 * a customer's students or courses. That customer is frozen at their last good sources (from the
 * previous build, lib/source-freeze.ts) and everyone else deploys; without a good copy the build fails.
 * Otherwise (local dev, CI): such sources are skipped with a warning.
 *
 * A customer whose config files have mistakes is frozen the same way (in any mode), so one customer's
 * mistake doesn't stop every customer's deploy. So is a customer who takes a course or site name that
 * another customer had in the last good build (a new customer is left out until they rename it). Who had
 * the name first is never guessed: when it isn't clear, the build stops. A course's `salesPage` that is
 * broken or gone is only logged: it freezes nobody and stops nothing. Nor does a course or site whose
 * offering.yaml or site.yaml has a mistake: it isn't there until it's corrected, and the owner is told.
 *
 * See docs/content-sources.md.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { checkCustomerConfig, missingSalesPages } from "../lib/config-check";
import { refusedContent } from "../lib/content-file-problem";
import { findCollectionItem, listCollectionSlugs, markerFile, nameClashes, type NameClash } from "../lib/content-roots";
import { findSymlinks, keepOnlyPlatformFolders } from "../lib/source-prune";
import { EXTERNAL_CONTENT_DIR, githubCloneDir, loadSourcesConfig, sourceRootDir, type CustomerSpec, type SourcesConfig } from "../lib/sources";
import { BUILD_INFO_FILE, sourceKey, sourcesFingerprint } from "../lib/source-fingerprint";
import {
  goodSnapshotHas,
  goodSnapshotHasRenamedRepo,
  neverHadGoodSnapshot,
  readLocalNames,
  restoreGoodSnapshot,
  saveGoodSnapshot,
  saveLocalNames,
} from "../lib/source-freeze";
import { sendAlert } from "../lib/alerts";
import { freshSourceProof, writeFreshSourceProofs, type FreshSourceProof } from "../lib/source-provenance";

const projectRoot = process.cwd();
// Load .env, .env.local, .env.production[.local] the same way `next build` does, so tokens and
// SOURCES_STRICT set there apply here too (this script runs before Next.js loads them).
loadEnvConfig(projectRoot, process.env.NODE_ENV === "development", { info: () => {}, error: console.error });
const strict = process.env.VERCEL === "1" || process.env.SOURCES_STRICT === "1";

function log(msg: string) {
  console.log(`[content-sources] ${msg}`);
}

let config: SourcesConfig;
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
/** Successful clone/prune/root checks, pending customer-wide validation and settlement below. */
const materialized = new Map<string, FreshSourceProof[]>();
const incompleteLocal = new Set<string>();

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
  return sha;
}

const some = (paths: string[]) => paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` (+${paths.length - 5} more)` : "");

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
      let commit: string | undefined;
      if (source.type === "github") {
        const token = source.tokenEnv ? process.env[source.tokenEnv]?.trim() : undefined;
        if (source.tokenEnv && !token) {
          throw new Error(`environment variable ${source.tokenEnv} (token for ${source.repo}) is not set`);
        }
        const target = githubCloneDir(projectRoot, customer.id, source.id);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const sha = clone(source.repo, source.ref, token, target);
        commit = sha;
        cloned.push({ repo: source.repo, ref: source.ref, sha });
        // The layout too (id and path), so a good copy is replaced when only sources.yaml changed.
        commitsOf.set(customer.id, [...(commitsOf.get(customer.id) ?? []), `${source.id}:${sourceKey(source.repo, source.ref)}=${sha}:${source.path ?? ""}`]);
        // Only config/ and content/ are used; drop the rest (e.g. raw exports with personal data).
        const links = findSymlinks(target);
        keepOnlyPlatformFolders(target, source.path);
        const refused = findSymlinks(target);
        if (refused.length) {
          fs.rmSync(target, { recursive: true, force: true });
          throw new Error(`config/ or content/ contains symlinks, which are not allowed in content sources: ${some(refused)}`);
        }
        if (links.length) log(`${label}: ignored symlinks outside config/ and content/: ${some(links)}`);
      }
      const root = sourceRootDir(projectRoot, customer.id, source);
      if (!fs.existsSync(root)) {
        throw new Error(`folder ${path.relative(projectRoot, root) || "."} does not exist`);
      }
      const where = source.type === "github" ? `${source.repo}${source.ref ? `@${source.ref}` : ""}` : source.type;
      log(`${label} (${where}${source.path ? `, path ${source.path}` : ""}): ${describe(root)}`);
      if (source.type === "github" && commit) {
        const proof = freshSourceProof(customer.id, source, commit);
        if (proof) materialized.set(customer.id, [...(materialized.get(customer.id) ?? []), proof]);
      }
    } catch (e) {
      // A source that couldn't be fetched counts as "missing" in the fingerprint, so this build never
      // looks up to date (the scheduled check keeps retrying until a build has every source).
      if (source.type === "github" && !cloned.some((c) => c.repo === source.repo && c.ref === source.ref)) {
        cloned.push({ repo: source.repo, ref: source.ref, sha: null });
      }
      const msg = `${label}: ${e instanceof Error ? e.message : String(e)}`;
      if (source.type === "github") problems.set(customer.id, [...(problems.get(customer.id) ?? []), msg]);
      else { localProblems.push(msg); incompleteLocal.add(customer.id); }
      console[strict ? "error" : "warn"](`[content-sources] ${strict ? "ERROR" : "skipping"} ${msg}`);
    }
  }
}

// Check each customer's admins, students, discounts and referral settings now: the site reads them at
// request time, and one bad entry would break the admin (or checkout) on the live site. See
// lib/config-check.ts. A customer with a source that couldn't be fetched (strict mode), with a config
// mistake or with a course or site name that is taken is frozen at their last good sources; everyone
// else deploys. Without a good copy, the build stops and the last good deploy stays live, as before.
const fatal: string[] = strict ? [...localProblems] : [];
/**
 * Where each customer's sources come from now. A customer only ever leaves "fresh", so settling ends,
 * and the outcome doesn't depend on the order of sources.yaml. "failed": the build stops.
 */
const standing = new Map<string, "fresh" | "frozen" | "out" | "failed">(config.customers.map((c) => [c.id, "fresh"]));
const inStanding = (s: string) => config.customers.map((c) => c.id).filter((id) => standing.get(id) === s);
/** What to say about the customers that are frozen or left out, once everything is settled. */
const setAside: string[] = [];

/** Puts a customer's last good copy in place of this build's sources; without one that fits, the build stops. */
function freeze(c: CustomerSpec, problems: string[], why: string): void {
  const restored = restoreGoodSnapshot(projectRoot, c.id);
  // The copy must have every GitHub source as sources.yaml lays them out now: a missing root would
  // pass the check (absent files are allowed) and deploy without that source's students or courses.
  const missing = restored ? c.sources.filter((src) => src.type === "github" && !fs.existsSync(sourceRootDir(projectRoot, c.id, src))) : [];
  if (missing.length) {
    console.error(`[content-sources] ERROR ${c.id}: the last good copy has no ${missing.map((m) => m.id).join(", ")} (sources.yaml changed since); it can't stand in.`);
  }
  if (!restored || missing.length) {
    standing.set(c.id, "failed");
    fatal.push(...problems);
    return;
  }
  standing.set(c.id, "frozen");
  setAside.push(`${c.id}: ${why}; this customer keeps the sources of ${restored.savedAt} and everyone else deploys. Fix them in the customer's repo.`);
}

/** Names of the `self` and `dir:` sources in the last good build: those have no copy. */
const localNames = readLocalNames(projectRoot);

/** Whether the customer had the name in the last good build: in the copy of its GitHub sources, or in a local one. */
function hadName(c: CustomerSpec, { collection, slug }: NameClash): boolean {
  if (localNames.get(c.id)?.includes(`${collection}/${slug}`)) return true;
  return c.sources.some(
    (src) => src.type === "github" && goodSnapshotHas(projectRoot, c.id, path.join(src.id, src.path ?? "", "content", collection, slug, markerFile(collection)))
  );
}

/** No earlier build had this customer: not under this `id`, and none of its repository/ref/path sources under one that is gone. */
function isNew(c: CustomerSpec): boolean {
  return (
    !localNames.has(c.id) &&
    neverHadGoodSnapshot(projectRoot, c.id) &&
    c.sources.every((src) => src.type === "github" && !goodSnapshotHasRenamedRepo(projectRoot, config.customers.map((x) => x.id), src.repo, src.path, src.ref))
  );
}

/**
 * Settles one name that several sources have; false when it can't. Two sources of one customer: that
 * customer's own mistake. Two customers: the one who had the name in the last good copy keeps it, and
 * the others are frozen at theirs. A customer that no build has had yet has nothing to go back to and is
 * left out as a whole; one whose `id` was renamed, or that came from a `dir:` source, is not such a
 * customer, so without a copy the build stops. Nobody or several had it, or the name is still there after freezing: unclear, so
 * the build stops.
 */
function settleName(clash: NameClash): boolean {
  const claimants = config.customers.filter((c) => clash.customers.includes(c.id));
  const owners = claimants.filter((c) => hadName(c, clash));
  if (claimants.length > 1 && owners.length !== 1) return false;
  const wrong = claimants.filter((c) => standing.get(c.id) === "fresh" && (claimants.length === 1 || c !== owners[0]));
  if (!wrong.length) return false;
  console.error(`[content-sources] ERROR ${clash.message}${claimants.length > 1 ? ` ${owners[0]!.id} had it in the last good build and keeps it.` : ""}`);
  for (const c of wrong) {
    if (claimants.length > 1 && isNew(c)) {
      fs.rmSync(path.join(projectRoot, EXTERNAL_CONTENT_DIR, c.id), { recursive: true, force: true });
      standing.set(c.id, "out");
      setAside.push(`${c.id}: a course or site name is another customer's, and no earlier build had this customer; it is left out of the site and everyone else deploys. Rename it in the customer's repo.`);
    } else {
      if (claimants.length > 1 && c.sources.every((src) => src.type === "github") && neverHadGoodSnapshot(projectRoot, c.id)) {
        console.error(`[content-sources] ERROR ${c.id}: not a new customer (its id in sources.yaml was renamed, or it moved from a dir: source), so it isn't left out, and it has no good copy under this id.`);
      }
      freeze(c, [clash.message], claimants.length > 1 ? "a course or site name is another customer's" : "a course or site name is there twice");
    }
  }
  return true;
}

for (const c of config.customers) {
  const failed = strict ? (problems.get(c.id) ?? []) : [];
  if (failed.length) freeze(c, failed, `${failed.length} source(s) failed`);
}
for (;;) {
  // Names first: with one name in two sources, nothing below can tell whose content it reads. A
  // good copy put in place can bring a name back, so look again after every change.
  const clashes = nameClashes();
  if (clashes.length) {
    if (clashes.some(settleName)) continue;
    for (const clash of clashes) {
      const { message, customers } = clash;
      fatal.push(message);
      const unclear = customers.length > 1 && config.customers.filter((c) => customers.includes(c.id) && hadName(c, clash)).length !== 1;
      console.error(`[content-sources] ERROR ${message}${unclear ? " It isn't clear which customer had the name first." : ""}`);
    }
    break;
  }
  const mistakes = config.customers
    .filter((c) => standing.get(c.id) === "fresh" || standing.get(c.id) === "frozen")
    .map((c) => ({ c, found: checkCustomerConfig(c.id) }))
    .filter(({ found }) => found.length);
  if (!mistakes.length) break;
  for (const { c, found } of mistakes) {
    const wasFrozen = standing.get(c.id) === "frozen";
    for (const p of found) console.error(`[content-sources] ERROR ${p}${wasFrozen ? " (in the last good copy, too)" : ""}`);
    if (wasFrozen) {
      standing.set(c.id, "failed");
      fatal.push(...found);
    } else {
      freeze(c, found, `${found.length} config file(s) have mistakes`);
    }
  }
}

const frozen = inStanding("frozen");
const leftOut = inStanding("out");
const salesPagesGone: string[] = [];
/** Courses and sites that can't be opened: "<customer>/<slug>: <why>". */
const refused: string[] = [];
if (!fatal.length) {
  for (const line of setAside) console.error(`[content-sources] ERROR ${line}`);
  // Every customer with a local source, so a later move to GitHub doesn't make it look new.
  const local = config.customers.filter((c) => c.sources.some((src) => src.type !== "github"));
  const names = new Map(
    local.map((c) => [
      c.id,
      (["offerings", "sites"] as const).flatMap((collection) =>
        listCollectionSlugs(collection, c.id)
          .filter((slug) => findCollectionItem(collection, slug)?.root.sourceType !== "github")
          .map((slug) => `${collection}/${slug}`)
      ),
    ])
  );
  try {
    saveLocalNames(projectRoot, names);
  } catch (e) {
    console.warn(`[content-sources] could not keep the names of the local sources: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const c of config.customers) {
    // Of a frozen customer too: the last good copy may have a key that this version no longer accepts.
    refused.push(...refusedContent(c.id).map((p) => `${c.id}/${p}`));
    // A sales page that is gone costs its course a link, so nothing is frozen for it: enrollments must go live.
    const gone = missingSalesPages(c.id);
    for (const p of gone) console.error(`[content-sources] ERROR ${p}; the build continues`);
    if (standing.get(c.id) !== "fresh") continue; // the "frozen" alert is enough
    if (gone.length) salesPagesGone.push(c.id);
    // The copies tell who had a name first, so they are kept only from a build that goes on, and
    // never without a source that couldn't be fetched (skipped when not strict).
    if (problems.has(c.id)) continue;
    try {
      saveGoodSnapshot(projectRoot, c.id, commitsOf.get(c.id) ?? []);
    } catch (e) {
      console.warn(`[content-sources] ${c.id}: could not keep a good copy of the sources: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // This manifest is outside cloned/customer snapshot input and only identifies fresh
  // validated bytes. Never give an optional trusted-source capability to frozen,
  // left-out or partially fetched customers, even when their configured tuple matches.
  writeFreshSourceProofs(projectRoot, config.customers.flatMap(c =>
    standing.get(c.id) === "fresh" && !problems.has(c.id) && !incompleteLocal.has(c.id) ? materialized.get(c.id) ?? [] : []));
}

// Publish which commits this build used (no repository names: only a hash), for the scheduled
// redeploy check (.github/workflows/redeploy-on-source-change.yml). A source that couldn't be fetched
// is "missing", so the check keeps retrying; a source with a mistake (in a config file, a symlink, a
// name that is taken) has its real commit, so the next commit (the fix) deploys.
fs.mkdirSync(path.dirname(path.join(projectRoot, BUILD_INFO_FILE)), { recursive: true });
fs.writeFileSync(
  path.join(projectRoot, BUILD_INFO_FILE),
  JSON.stringify({ sources: sourcesFingerprint(cloned), builtAt: new Date().toISOString() }) + "\n"
);

if (fatal.length) {
  console.error(`[content-sources] ${fatal.length} problem(s) and no good copy from an earlier build that settles them; stopping the build.`);
  process.exit(1);
}
log(`config files checked: admins, students, discounts, referrals, groups; offering salesPage links.${frozen.length ? ` Frozen at their last good sources: ${frozen.join(", ")}.` : ""}${leftOut.length ? ` Left out: ${leftOut.join(", ")}.` : ""}`);
// The build succeeds, so tell the owner: a frozen customer gets no new students, enrollments or lessons.
if (frozen.length && strict) {
  void sendAlert({
    title: "A customer's sources are frozen at the last good build",
    details: { customers: frozen.join(", "), why: "a source couldn't be fetched, a config file has a mistake or a course or site name is taken; see the build log" },
  });
}
// Nothing of a left-out customer is on the site, and nothing on it would say so.
if (leftOut.length && strict) {
  void sendAlert({
    title: "A new customer is left out of the site",
    details: { customers: leftOut.join(", "), why: "one of their course or site names is another customer's; rename it in their repository; see the build log" },
  });
}
// The page itself answers "not found" now, and only the build log would say so.
if (salesPagesGone.length && strict) {
  void sendAlert({
    title: "A course's sales page is missing",
    details: { customers: salesPagesGone.join(", "), why: "salesPage in offering.yaml names a page or site that is missing or broken; the course's own page is used meanwhile; see the build log" },
  });
}
// Visitors get "not found" there. The content check, which runs next, logs every message, but nobody reads the log of a build that succeeds.
if (refused.length && strict) {
  void sendAlert({
    title: "A course or site can't be opened",
    details: { "how many": String(refused.length), first: refused[0], why: "its content has a mistake; correct it in the content repository; the admin and the build log show every one" },
  });
}
