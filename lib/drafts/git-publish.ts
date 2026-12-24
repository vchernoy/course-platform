/**
 * Publishing a draft from the admin into the content source's GitHub repository (a commit through
 * the GitHub Contents API), for sources with `publish: { tokenEnv: NAME }` in config/sources.yaml.
 * The site serves the build's clone of that repository, so the change goes live with the next
 * build; the scheduled redeploy (docs/content-sources.md, "Batched deploys") starts one within
 * about 15 minutes.
 *
 * Safety: the file must still be exactly what this build serves. If someone changed it in the
 * repository since (another publish, a commit by hand), nothing is written: reload after the next
 * deploy and publish again. GitHub's own `sha` check closes the race between reading and writing.
 */
import path from "path";
import { loadSourcesConfig, sourceRootDir } from "@/lib/sources";
import { localPublishDisabledReason } from "@/lib/drafts/deployment-policy";

type Fetch = typeof fetch;

export type GitPublishTarget = {
  repo: string;
  ref?: string;
  /** Path of the file inside the repository. */
  repoPath: string;
  tokenEnv: string;
};

export type GitPublishDeps = { fetch?: Fetch; env?: Record<string, string | undefined>; projectRoot?: string };

/** The GitHub file a published file of the build lives in, when its source is set up for publishing. */
export function gitPublishTarget(filePath: string, projectRoot: string = process.cwd()): GitPublishTarget | null {
  const resolved = path.resolve(filePath);
  for (const customer of loadSourcesConfig(projectRoot).customers) {
    for (const source of customer.sources) {
      if (source.type !== "github" || !source.publish) continue;
      const root = sourceRootDir(projectRoot, customer.id, source);
      const rel = path.relative(path.resolve(root), resolved);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      const inRoot = rel.split(path.sep).join("/");
      return {
        repo: source.repo,
        ...(source.ref ? { ref: source.ref } : {}),
        repoPath: source.path ? `${source.path}/${inRoot}` : inRoot,
        tokenEnv: source.publish.tokenEnv,
      };
    }
  }
  return null;
}

/** A target whose token is set, or why there is none (null target: the source isn't set up). */
export function usableGitPublishTarget(
  filePath: string,
  deps: GitPublishDeps = {}
): { target: GitPublishTarget } | { target: null; reason: string | null } {
  const target = gitPublishTarget(filePath, deps.projectRoot);
  if (!target) return { target: null, reason: null };
  const env = deps.env ?? process.env;
  if (!env[target.tokenEnv]?.trim()) return { target: null, reason: `Publishing isn't set up yet: the ${target.tokenEnv} token is missing in this deployment.` };
  return { target };
}

const normalize = (s: string) => s.replace(/\r\n/g, "\n");

/** GitHub answered the commit itself with a status that says neither done nor changed. */
export class GitPublishRefused extends Error {
  constructor(readonly status: number) {
    super(`GitHub refused the publish (HTTP ${status})`);
  }
}

/**
 * Replaces the file in the repository with `body`, but only while it still holds `expected` (what
 * this build serves). "changed": it doesn't (or changed during the write); nothing was written.
 */
export async function publishToGitHub(
  target: GitPublishTarget,
  body: string,
  expected: string,
  message: string,
  deps: GitPublishDeps = {}
): Promise<"published" | "changed"> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const token = env[target.tokenEnv]?.trim();
  if (!token) throw new Error(`publish token ${target.tokenEnv} is not set`);
  const url = `https://api.github.com/repos/${target.repo}/contents/${target.repoPath.split("/").map(encodeURIComponent).join("/")}`;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "course-platform",
  };
  const current = await fetchImpl(`${url}${target.ref ? `?ref=${encodeURIComponent(target.ref)}` : ""}`, { headers, cache: "no-store" });
  if (current.status === 404) return "changed";
  if (!current.ok) throw new Error(`GitHub read failed (HTTP ${current.status})`);
  const file = (await current.json()) as { sha?: unknown; content?: unknown; encoding?: unknown };
  if (typeof file.sha !== "string" || typeof file.content !== "string" || file.encoding !== "base64") {
    throw new Error("GitHub returned an unexpected file");
  }
  const text = Buffer.from(file.content, "base64").toString("utf8");
  if (normalize(text) !== normalize(expected)) return "changed";
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      message,
      content: Buffer.from(body, "utf8").toString("base64"),
      sha: file.sha,
      ...(target.ref ? { branch: target.ref } : {}),
    }),
  });
  if (res.status === 200 || res.status === 201) return "published";
  // The file moved on between the read and the write. A 422 isn't that: GitHub didn't accept the
  // request itself (a branch that is gone, a rule of the repository), and waiting for a deploy won't help.
  if (res.status === 409) return "changed";
  throw new GitPublishRefused(res.status);
}

/**
 * Why Publish is off for this published file, or null when it works: a commit when its source is
 * set up for publishing (and the token is set), otherwise a direct write (not on Vercel).
 */
export function publishDisabledReasonFor(filePath: string): string | null {
  const git = usableGitPublishTarget(filePath);
  if (git.target) return null;
  return git.reason ?? localPublishDisabledReason();
}
