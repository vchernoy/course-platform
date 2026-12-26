/**
 * The daily copies of student state in each customer's private users repository (the source with
 * `enrollments:` in sources.yaml): a branch of its own, `student-log`, with one dated file per kind
 * for each of the last KEEP_DAYS days (and, after a loss, the last good one for up to HOLD_DAYS).
 *
 *   <customer>/user-state/2027-03-14.json   lib/user-state-backup.ts
 *   <customer>/course-log/2027-03-14.json   lib/course-log-backup.ts
 *
 * - **Never starts a deploy.** The build clones the source's own branch, and the redeploy check
 *   compares that branch's head only (lib/source-fingerprint.ts).
 * - **One commit without a parent**, replaced each day, so what was deleted from Redis is gone from
 *   the branch too once its last dated file is dropped, and never stays in a history.
 * - **Several days**, so an emptied Redis can't overwrite the only good copy. `shrunk` names a copy
 *   that is much smaller than one still kept (the job alerts the owner). While that lasts, the last
 *   good copy is held beyond KEEP_DAYS, until the size recovers or HOLD_DAYS have passed.
 *
 * Replacing a branch is a forced update, so before it anything unexpected is refused: a repository
 * that isn't private, a branch that is the default one or that a source is built from, and a branch
 * that holds any file this module wouldn't write. The branch moves last: whatever fails before that
 * leaves the old copies in place.
 *
 * A folder source (local development, self-hosting) gets the same files under `student-log/`.
 */
import fs from "node:fs";
import path from "node:path";
import { gitBlobSha, putEnrollmentsFile, type WriteDeps } from "@/lib/enrollment-writer";
import { enrollmentsSource, loadSourcesConfig, sourceRootDir, type SourcesConfig, type SourceSpec } from "@/lib/sources";

/** The only branch this module ever writes to. */
export const LOG_BRANCH = "student-log";
/** How many days of copies are kept, today's included. */
export const KEEP_DAYS = 7;
/** The last good copy is held at most this many days while the newer ones are much smaller. */
export const HOLD_DAYS = 30;
export const COPY_KINDS = ["user-state", "course-log"] as const;
export type CopyKind = (typeof COPY_KINDS)[number];

/**
 * `withoutExpired`: an older copy of this kind as it would be if everything that was due to be deleted
 * since were gone from it, so that this doesn't pass for a loss. Used only when the size has dropped.
 */
export type DailyCopy = { kind: CopyKind; body: string; withoutExpired?: (older: string) => string };
export type KeptCopy = { path: string; customer: string; kind: CopyKind; day: string; size: number; sha: string };
/** `shrunk`: kinds whose new copy is much smaller than the largest one still kept. */
export type ReplaceResult = { result: "created" | "replaced"; shrunk: CopyKind[] };

const COPY_PATH = new RegExp(`^([a-z0-9][a-z0-9-]*)/(${COPY_KINDS.join("|")})/(\\d{4}-\\d{2}-\\d{2})\\.json$`);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /^[0-9a-f]{40,64}$/;
const TIMEOUT_MS = 20_000;

type GitHubSource = Extract<SourceSpec, { type: "github" }>;

/** "Much smaller": under 70% of the largest kept copy, and not just a few entries less. */
export function muchSmaller(size: number, largestKept: number): boolean {
  return size < largestKept * 0.7 && largestKept - size >= 500;
}

/** The first day (YYYY-MM-DD) still kept when `day` is written: `days` days, that one included. */
export function oldestKeptDay(day: string, days: number = KEEP_DAYS): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

function parseCopyPath(p: string): Pick<KeptCopy, "path" | "customer" | "kind" | "day"> | null {
  const m = COPY_PATH.exec(p);
  return m ? { path: p, customer: m[1]!, kind: m[2] as CopyKind, day: m[3]! } : null;
}

/**
 * Throws unless `branch` may be replaced by force: exactly LOG_BRANCH, not the repository's default
 * branch (which must be known), and not the branch any source of any customer is built from.
 */
export function assertReplaceable(branch: string, repo: string, defaultBranch: unknown, config: SourcesConfig): void {
  const no = (why: string) => new Error(`refusing to replace the branch ${JSON.stringify(branch)} of ${repo}: ${why}`);
  if (branch !== LOG_BRANCH) throw no(`only ${LOG_BRANCH} is ever replaced`);
  if (typeof defaultBranch !== "string" || !defaultBranch) throw no("the default branch isn't known");
  if (defaultBranch === branch) throw no("it is the default branch");
  for (const c of config.customers) {
    for (const s of c.sources) {
      if (s.type === "github" && s.repo.toLowerCase() === repo.toLowerCase() && s.ref?.replace(/^(refs\/)?heads\//, "") === branch) {
        throw no(`source ${c.id}/${s.id} is built from it`);
      }
    }
  }
}

type Api = {
  json(what: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>>;
  /** Null when GitHub answers 404. */
  find(what: string, path: string): Promise<Record<string, unknown> | null>;
  text(what: string, path: string): Promise<string>;
};

function githubApi(source: GitHubSource, deps: WriteDeps): Api {
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? (deps.env ?? process.env)[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const send = (method: string, p: string, body?: unknown, accept = "application/vnd.github+json") =>
    (deps.fetch ?? fetch)(`https://api.github.com/repos/${source.repo}${p}`, {
      method,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        accept,
        "x-github-api-version": "2022-11-28",
        "user-agent": "course-platform",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  // Status only: GitHub's answers may repeat what was sent.
  const ok = (what: string, res: Response) => {
    if (!res.ok) throw new Error(`GitHub: ${what} failed for ${source.repo} (HTTP ${res.status})`);
    return res;
  };
  return {
    json: async (what, method, p, body) => (await ok(what, await send(method, p, body)).json()) as Record<string, unknown>,
    find: async (what, p) => {
      const res = await send("GET", p);
      return res.status === 404 ? null : ((await ok(what, res).json()) as Record<string, unknown>);
    },
    text: async (what, p) => ok(what, await send("GET", p, undefined, "application/vnd.github.raw+json")).text(),
  };
}

function shaOf(what: string, v: unknown): string {
  if (typeof v !== "string" || !SHA_RE.test(v)) throw new Error(`GitHub: ${what} gave an unexpected answer`);
  return v;
}

const blobText = (api: Api, sha: string) => api.text("reading a copy", `/git/blobs/${shaOf("reading a copy", sha)}`);

/** The copies on the branch now, or null when there is no such branch. Refuses a branch with anything else on it. */
async function copiesOnBranch(api: Api, repo: string): Promise<KeptCopy[] | null> {
  const ref = await api.find("reading the branch", `/git/ref/heads/${LOG_BRANCH}`);
  if (!ref) return null;
  const head = shaOf("reading the branch", (ref.object as { sha?: unknown } | undefined)?.sha);
  const commit = await api.json("reading the commit", "GET", `/git/commits/${head}`);
  const treeSha = shaOf("reading the commit", (commit.tree as { sha?: unknown } | undefined)?.sha);
  const tree = await api.json("reading the tree", "GET", `/git/trees/${treeSha}?recursive=1`);
  if (tree.truncated !== false || !Array.isArray(tree.tree)) throw new Error("GitHub: reading the tree gave an unexpected answer");
  const out: KeptCopy[] = [];
  for (const e of tree.tree as { path?: unknown; type?: unknown; mode?: unknown; sha?: unknown; size?: unknown }[]) {
    if (e.type === "tree") continue;
    const at = typeof e.path === "string" && e.type === "blob" && e.mode === "100644" ? parseCopyPath(e.path) : null;
    if (!at) throw new Error(`refusing to replace the branch ${LOG_BRANCH} of ${repo}: it holds files that aren't daily copies`);
    out.push({ ...at, size: typeof e.size === "number" ? e.size : 0, sha: shaOf("reading the tree", e.sha) });
  }
  return out;
}

type Reader = (copy: KeptCopy) => Promise<string>;

/** The older copies' sizes to compare today's with (see DailyCopy.withoutExpired). Read only when one is much larger. */
async function comparableSizes(older: readonly KeptCopy[], today: DailyCopy | undefined, size: number, read: Reader): Promise<number[]> {
  const sizes = older.map((k) => k.size);
  const without = today?.withoutExpired;
  if (!without || !sizes.some((s) => muchSmaller(size, s))) return sizes;
  return Promise.all(
    older.map(async (k) => {
      try {
        return Buffer.byteLength(without(await read(k)), "utf8");
      } catch {
        return k.size; // Can't tell what has expired, so it counts whole: rather an alert too many.
      }
    })
  );
}

/**
 * Which of the existing copies stay next to the ones written for `day`, and which kinds shrank.
 *
 * - The customer's own: the last KEEP_DAYS days. When the newest copy of a kind is much smaller than an
 *   older one, also the last good one (the newest that isn't itself much smaller than the largest),
 *   for at most HOLD_DAYS. A kind that couldn't be copied today counts as empty unless it has a copy of
 *   today already.
 * - Another customer's on the same branch: whether one is held is for that customer's own run to say,
 *   so up to HOLD_DAYS here. Of a customer that is no longer configured, KEEP_DAYS.
 */
async function planKept(
  customer: string,
  day: string,
  copies: readonly DailyCopy[],
  existing: readonly KeptCopy[],
  configured: ReadonlySet<string>,
  read: Reader
): Promise<{ kept: KeptCopy[]; shrunk: CopyKind[] }> {
  const recent = oldestKeptDay(day);
  const held = oldestKeptDay(day, HOLD_DAYS);
  const kept = new Set(existing.filter((k) => k.customer !== customer && k.day <= day && k.day >= (configured.has(k.customer) ? held : recent)));
  const shrunk: CopyKind[] = [];
  for (const kind of COPY_KINDS) {
    const today = copies.find((c) => c.kind === kind);
    const own = existing.filter((k) => k.customer === customer && k.kind === kind && k.day <= day && k.day >= held);
    for (const k of own) if (k.day >= recent && !(today && k.day === day)) kept.add(k);
    const older = own.filter((k) => k.day < day).sort((a, b) => b.day.localeCompare(a.day));
    const size = today ? Buffer.byteLength(today.body, "utf8") : (own.find((k) => k.day === day)?.size ?? 0);
    const sizes = await comparableSizes(older, today, size, read);
    const largest = Math.max(0, ...sizes);
    if (!muchSmaller(size, largest)) continue;
    if (today) shrunk.push(kind);
    kept.add(older.find((_, i) => !muchSmaller(sizes[i]!, largest))!);
  }
  return { kept: existing.filter((k) => kept.has(k)), shrunk };
}

/**
 * Writes the customer's copies for `day` (YYYY-MM-DD, UTC) and drops the old ones (planKept says
 * which); a second run on the same day replaces that day's. Other customers' copies on the same
 * repository's branch are kept.
 */
export async function writeDailyCopies(customer: string, day: string, copies: readonly DailyCopy[], deps: WriteDeps = {}): Promise<ReplaceResult> {
  if (!DAY_RE.test(day)) throw new Error("day must be YYYY-MM-DD");
  if (!copies.length) throw new Error("nothing to copy");
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  const fileOf = (kind: CopyKind) => `${customer}/${kind}/${day}.json`;
  const config = loadSourcesConfig(projectRoot);
  const plan = (existing: readonly KeptCopy[], read: Reader) => planKept(customer, day, copies, existing, new Set(config.customers.map((c) => c.id)), read);
  if (source.type === "dir") return writeToFolder(projectRoot, customer, source, copies, fileOf, plan, deps);

  const api = githubApi(source, deps);
  const repo = await api.json("reading the repository", "GET", "");
  if (repo.private !== true) throw new Error(`refusing to write to ${source.repo}: the repository is not private`);
  assertReplaceable(LOG_BRANCH, source.repo, repo.default_branch, config);

  const onBranch = await copiesOnBranch(api, source.repo);
  const { kept, shrunk } = await plan(onBranch ?? [], (k) => blobText(api, k.sha));
  const entry = (p: string, sha: string) => ({ path: p, mode: "100644", type: "blob", sha });
  const tree = kept.map((k) => entry(k.path, k.sha));
  for (const c of copies) {
    // The same content as another day's copy is already stored (git names a file by its content).
    const known = gitBlobSha(c.body);
    const sha = kept.some((k) => k.sha === known) ? known : shaOf("storing a copy", (await api.json("storing a copy", "POST", "/git/blobs", { content: c.body, encoding: "utf-8" })).sha);
    tree.push(entry(fileOf(c.kind), sha));
  }
  const treeSha = shaOf("making the tree", (await api.json("making the tree", "POST", "/git/trees", { tree })).sha);
  const commit = shaOf("making the commit", (await api.json("making the commit", "POST", "/git/commits", { message: `Student state, daily copies (${day})`, tree: treeSha, parents: [] })).sha);
  if (onBranch) await api.json("replacing the branch", "PATCH", `/git/refs/heads/${LOG_BRANCH}`, { sha: commit, force: true });
  else await api.json("creating the branch", "POST", "/git/refs", { ref: `refs/heads/${LOG_BRANCH}`, sha: commit });
  return { result: onBranch ? "replaced" : "created", shrunk };
}

const folderOf = (projectRoot: string, customer: string, source: SourceSpec) => path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), LOG_BRANCH);

/** The copies in a folder source's `student-log/`. Anything else there is left alone. */
function copiesInFolder(root: string, customer: string): KeptCopy[] {
  const out: KeptCopy[] = [];
  for (const kind of COPY_KINDS) {
    let names: string[];
    try {
      names = fs.readdirSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, customer, kind));
    } catch {
      continue;
    }
    for (const name of names) {
      const at = parseCopyPath(`${customer}/${kind}/${name}`);
      const st = at && fs.lstatSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, at.path));
      if (at && st?.isFile()) out.push({ ...at, size: st.size, sha: "" });
    }
  }
  return out;
}

async function writeToFolder(
  projectRoot: string,
  customer: string,
  source: SourceSpec,
  copies: readonly DailyCopy[],
  fileOf: (kind: CopyKind) => string,
  plan: (existing: readonly KeptCopy[], read: Reader) => ReturnType<typeof planKept>,
  deps: WriteDeps
): Promise<ReplaceResult> {
  const root = folderOf(projectRoot, customer, source);
  const before = copiesInFolder(root, customer);
  // Read before today's files are written: a second run on the same day replaces that day's.
  const { kept, shrunk } = await plan(before, async (k) => fs.readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, k.path), "utf8"));
  for (const c of copies) await putEnrollmentsFile(customer, `${LOG_BRANCH}/${fileOf(c.kind)}`, c.body, "", deps);
  const written = new Set(copies.map((c) => fileOf(c.kind)));
  for (const k of before) if (!kept.includes(k) && !written.has(k.path)) fs.rmSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, k.path), { force: true });
  return { result: before.length ? "replaced" : "created", shrunk };
}

/** The customer's daily copies that exist now, newest first (for a restore). */
export async function listDailyCopies(customer: string, deps: WriteDeps = {}): Promise<KeptCopy[]> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  const all = source.type === "dir" ? copiesInFolder(folderOf(projectRoot, customer, source), customer) : ((await copiesOnBranch(githubApi(source, deps), source.repo)) ?? []);
  return all.filter((k) => k.customer === customer).sort((a, b) => b.day.localeCompare(a.day) || a.kind.localeCompare(b.kind));
}

/** The text of one copy that listDailyCopies returned. */
export async function readDailyCopy(copy: KeptCopy, deps: WriteDeps = {}): Promise<string> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(copy.customer, projectRoot);
  if (!source || !parseCopyPath(copy.path)) throw new Error("no such copy");
  if (source.type === "dir") return fs.readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ folderOf(projectRoot, copy.customer, source), copy.path), "utf8");
  return blobText(githubApi(source, deps), copy.sha);
}
