/**
 * One commit that changes several files of a course or site in its GitHub repository, for the admin's
 * structural edits (a new page and its entry in site.yaml, say). Two commits won't do: a build between
 * them would find a menu that names a missing page, and leave the whole site out.
 *
 * Through GitHub's Git Data API: read the branch's head, check the files there, make a tree on top of
 * the head's one, a commit, and move the branch. The branch moves last, so whatever fails before
 * leaves the repository as it was.
 *
 * Safety: each file must still be exactly what this build serves, or be absent when it is new. Only a
 * file that isn't written may have another text by now, when the change says so (`anyText`).
 * `force: false` lets the branch move only from the head that was checked. If someone else moved it
 * meanwhile, the files are checked again on the new head, once.
 */
import type { GitPublishDeps, GitPublishTarget } from "@/lib/drafts/git-publish";

/**
 * `expected` null: the file must not exist yet. `content` null: delete it. `content` equal to
 * `expected`: only checked, and left out of the commit; with `anyText` it must exist, with any text.
 */
export type RepoFileChange = { path: string; expected: string | null; content: string | null; anyText?: true };

/** Status-only failure; no response text or credentials retained. */
export class GitCommitHttpError extends Error {
  constructor(what: string, readonly status: number) {
    super(`GitHub: ${what} failed (HTTP ${status})`);
  }
}

const TIMEOUT_MS = 20_000;
/** The only folders an edit may touch: one course's or one site's. Never `config/`. */
const ITEM_FOLDER = /^(?:[^/]+\/)*content\/(?:offerings|sites)\/[a-z0-9-]+$/;

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const normalize = (s: string) => s.replace(/\r\n/g, "\n");
const same = (a: string | null, b: string | null) => (a === null || b === null ? a === b : normalize(a) === normalize(b));

function assertInFolder(folder: string, file: string): void {
  const bad = (p: string) => p.split("/").some((s) => s === "" || s === "." || s === ".." || s.includes("\\"));
  if (!ITEM_FOLDER.test(folder) || bad(folder) || !file.startsWith(`${folder}/`) || bad(file)) {
    throw new Error("refusing to commit a file outside the course's or site's folder");
  }
}

/**
 * Commits all `changes` at once. `target.repoPath` is the folder they must be in.
 * "committed": the repository has them, also when it already did (a double click, or an answer that
 * got lost on the way). "changed": some file isn't what this build serves; nothing was written.
 */
export async function commitFilesToGitHub(
  target: GitPublishTarget,
  changes: readonly RepoFileChange[],
  message: string,
  deps: GitPublishDeps = {}
): Promise<"committed" | "changed"> {
  if (!changes.length) throw new Error("nothing to commit");
  for (const c of changes) {
    assertInFolder(target.repoPath, c.path);
    // Never a way around the check of a file that this commit writes, creates or deletes.
    if (c.anyText && (c.expected === null || c.expected !== c.content)) throw new Error("only a file that isn't written may have any text");
  }
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const token = env[target.tokenEnv]?.trim();
  if (!token) throw new Error(`publish token ${target.tokenEnv} is not set`);

  const base = `https://api.github.com/repos/${target.repo}`;
  const send = (method: string, path: string, body?: unknown) =>
    fetchImpl(`${base}${path}`, {
      method,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "course-platform",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** The text at `at` in GitHub's answer, such as a sha. No response details in the error: status only. */
  const read = async (what: string, res: Response, at: (json: Record<string, Record<string, unknown>>) => unknown): Promise<string> => {
    if (!res.ok) throw new GitCommitHttpError(what, res.status);
    const value = at((await res.json()) as Record<string, Record<string, unknown>>);
    if (typeof value !== "string" || !value) throw new Error(`GitHub: ${what} gave an unexpected answer`);
    return value;
  };

  const branch = target.ref ?? (await read("reading the repository", await send("GET", ""), (j) => j.default_branch));
  const readHead = async () => read("reading the branch", await send("GET", `/git/ref/heads/${encodePath(branch)}`), (j) => j.object?.sha);
  const readFile = async (path: string, commit: string): Promise<string | null> => {
    const res = await send("GET", `/contents/${encodePath(path)}?ref=${commit}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new GitCommitHttpError("reading a file", res.status);
    const file = (await res.json()) as { type?: unknown; content?: unknown; encoding?: unknown };
    if (file.type !== "file" || typeof file.content !== "string" || file.encoding !== "base64") throw new Error("GitHub returned an unexpected file");
    return Buffer.from(file.content, "base64").toString("utf8");
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await readHead();
    const now = await Promise.all(changes.map((c) => readFile(c.path, head)));
    const holds = (c: RepoFileChange, i: number, text: string | null) => (c.anyText ? now[i] !== null : same(now[i]!, text));
    if (changes.every((c, i) => holds(c, i, c.content))) return "committed";
    if (!changes.every((c, i) => holds(c, i, c.expected))) return "changed";

    const baseTree = await read("reading the commit", await send("GET", `/git/commits/${head}`), (j) => j.tree?.sha);
    const tree = await read(
      "making the tree",
      await send("POST", "/git/trees", {
        base_tree: baseTree,
        tree: changes.filter((c) => !same(c.expected, c.content)).map((c) => ({ path: c.path, mode: "100644", type: "blob", ...(c.content === null ? { sha: null } : { content: c.content }) })),
      }),
      (j) => j.sha
    );
    const commit = await read("making the commit", await send("POST", "/git/commits", { message, tree, parents: [head] }), (j) => j.sha);

    let status: number | null = null;
    try {
      const res = await send("PATCH", `/git/refs/heads/${encodePath(branch)}`, { sha: commit, force: false });
      if (res.ok) return "committed";
      status = res.status;
    } catch {
      // No answer: the branch itself tells whether it moved.
    }
    const after = await readHead();
    if (after === commit) return "committed";
    if (after === head) {
      if (status !== null) throw new GitCommitHttpError("moving the branch", status);
      throw new Error("GitHub: moving the branch failed (no answer)");
    }
    // Someone else's commit came first (or, without an answer, on top of ours): look again.
  }
  return "changed";
}
