/**
 * The parts of GitHub's Git Data API that lib/log-branch.ts uses, on a real git repository in a
 * temporary folder, so tests can look at the result with git itself (`ls-remote`, `clone`, `log`).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

export class FakeGitHubGit {
  readonly dir: string;
  readonly calls: { method: string; path: string; body?: Record<string, unknown>; auth: string | null }[] = [];
  private = true;
  defaultBranch: unknown = "main";
  /** An answer from here replaces the usual one. */
  before: (method: string, path: string) => Response | void = () => undefined;

  constructor(tmp: string, readonly repo: string) {
    this.dir = path.join(tmp, "github.git");
    this.git(["init", "--bare", "-q", "-b", "main", this.dir], undefined, tmp);
  }

  git(args: string[], input?: string, cwd = this.dir, env: Record<string, string> = {}): string {
    const r = spawnSync("git", args, { cwd, input, encoding: "utf8", env: { ...ENV, ...env } });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  }

  tree(entries: { path: string; sha: string }[]): string {
    const index = path.join(this.dir, "test-index");
    fs.rmSync(index, { force: true });
    for (const e of entries) this.git(["update-index", "--add", "--cacheinfo", `100644,${e.sha},${e.path}`], undefined, this.dir, { GIT_INDEX_FILE: index });
    return this.git(["write-tree"], undefined, this.dir, { GIT_INDEX_FILE: index });
  }

  /** A commit on `branch` made outside the platform. */
  commit(branch: string, files: Record<string, string>): string {
    const tree = this.tree(Object.entries(files).map(([p, text]) => ({ path: p, sha: this.git(["hash-object", "-w", "--stdin"], text) })));
    const parent = this.head(branch);
    const sha = this.git(["commit-tree", tree, "-m", "by hand", ...(parent ? ["-p", parent] : [])]);
    this.git(["update-ref", `refs/heads/${branch}`, sha]);
    return sha;
  }

  head(branch: string): string | null {
    return this.git(["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]) || null;
  }

  files(branch: string): string[] {
    return this.git(["ls-tree", "-r", "--name-only", branch]).split("\n").filter(Boolean);
  }

  /** Writes to the repository (anything that isn't a GET). */
  get writes() {
    return this.calls.filter((c) => c.method !== "GET");
  }

  readonly fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const base = `https://api.github.com/repos/${this.repo}`;
    if (!url.startsWith(base)) throw new Error(`unexpected request: ${url}`);
    const p = url.slice(base.length);
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    this.calls.push({ method, path: p, ...(body ? { body } : {}), auth: headers.get("authorization") });
    const replaced = this.before(method, p);
    if (replaced) return replaced;
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    if (method === "GET" && p === "") return json({ private: this.private, default_branch: this.defaultBranch });
    const ref = /^\/git\/ref\/heads\/(.+)$/.exec(p)?.[1];
    if (method === "GET" && ref) {
      const sha = this.head(ref);
      return sha ? json({ ref: `refs/heads/${ref}`, object: { sha, type: "commit" } }) : json({}, 404);
    }
    const commit = /^\/git\/commits\/(\w+)$/.exec(p)?.[1];
    if (method === "GET" && commit) return json({ tree: { sha: this.git(["rev-parse", `${commit}^{tree}`]) } });
    const tree = /^\/git\/trees\/(\w+)\?recursive=1$/.exec(p)?.[1];
    if (method === "GET" && tree) {
      const rows = this.git(["ls-tree", "-r", "-t", "-l", tree]).split("\n").filter(Boolean);
      return json({
        truncated: false,
        tree: rows.map((r) => {
          const [, mode, type, sha, size, file] = /^(\d+) (\w+) (\w+)\s+(\S+)\t(.+)$/.exec(r)!;
          return { mode, type, sha, path: file, ...(type === "blob" ? { size: Number(size) } : {}) };
        }),
      });
    }
    const blob = /^\/git\/blobs\/(\w+)$/.exec(p)?.[1];
    if (method === "GET" && blob) return new Response(spawnSync("git", ["cat-file", "blob", blob], { cwd: this.dir, encoding: "utf8" }).stdout);
    if (method === "POST" && p === "/git/blobs") return json({ sha: this.git(["hash-object", "-w", "--stdin"], String(body!.content)) }, 201);
    if (method === "POST" && p === "/git/trees") return json({ sha: this.tree(body!.tree as { path: string; sha: string }[]) }, 201);
    if (method === "POST" && p === "/git/commits") {
      const parents = (body!.parents as string[]).flatMap((x) => ["-p", x]);
      return json({ sha: this.git(["commit-tree", String(body!.tree), "-m", String(body!.message), ...parents]) }, 201);
    }
    if (method === "POST" && p === "/git/refs") {
      const name = String(body!.ref).replace("refs/heads/", "");
      if (this.head(name)) return json({}, 422);
      this.git(["update-ref", String(body!.ref), String(body!.sha)]);
      return json({}, 201);
    }
    const moved = /^\/git\/refs\/heads\/(.+)$/.exec(p)?.[1];
    if (method === "PATCH" && moved) {
      if (!this.head(moved) || body!.force !== true) return json({}, 422);
      this.git(["update-ref", `refs/heads/${moved}`, String(body!.sha)]);
      return json({});
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
}
