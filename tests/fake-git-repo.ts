/** A small GitHub repository with the parts of the Git Data API that lib/drafts/git-commit.ts uses. */
import crypto from "node:crypto";

type Files = Record<string, string>;
type Commit = { files: Files; parent: string | null; message: string };

export class FakeGitRepo {
  readonly commits = new Map<string, Commit>();
  head: string;
  readonly calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  /** Runs before a request is answered; an answer replaces the usual one. */
  before: (method: string, path: string) => Response | void | Promise<Response | void> = () => undefined;
  private readonly trees = new Map<string, Files>();

  constructor(files: Files, readonly branch = "main") {
    this.head = this.add({ files, parent: null, message: "start" });
  }

  private add(c: Commit): string {
    const sha = crypto.createHash("sha1").update(`${this.commits.size}`).digest("hex");
    this.commits.set(sha, c);
    return sha;
  }

  /** Someone else's commit. */
  push(files: Partial<Files>): void {
    const next = { ...this.files, ...files } as Files;
    for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
    this.head = this.add({ files: next, parent: this.head, message: "someone else" });
  }

  get files(): Files {
    return this.commits.get(this.head)!.files;
  }

  /** The messages on the branch, newest first, without the starting commit. */
  get log(): string[] {
    const out: string[] = [];
    for (let c = this.commits.get(this.head)!; c.parent; c = this.commits.get(c.parent)!) out.push(c.message);
    return out;
  }

  readonly fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = decodeURIComponent(url.replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, ""));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    this.calls.push({ method, path, ...(body ? { body } : {}) });
    const replaced = await this.before(method, path);
    if (replaced) return replaced;
    const json = (status: number, value: unknown = {}) => new Response(JSON.stringify(value), { status });

    if (method === "GET" && path === "") return json(200, { default_branch: this.branch });
    if (path === `/git/ref/heads/${this.branch}` && method === "GET") return json(200, { object: { sha: this.head } });
    const file = /^\/contents\/(.+)\?ref=(\w+)$/.exec(path);
    if (method === "GET" && file) {
      const text = this.commits.get(file[2]!)?.files[file[1]!];
      return text === undefined ? json(404) : json(200, { type: "file", encoding: "base64", content: Buffer.from(text, "utf8").toString("base64") });
    }
    const commit = /^\/git\/commits\/(\w+)$/.exec(path)?.[1];
    if (method === "GET" && commit) return json(200, { tree: { sha: `tree-of-${commit}` } });
    if (method === "POST" && path === "/git/trees") {
      const files = { ...this.commits.get(String(body!.base_tree).slice("tree-of-".length))!.files };
      for (const e of body!.tree as { path: string; sha?: null; content?: string }[]) {
        // As GitHub: a path that isn't there can't be deleted.
        if (e.sha === null && !(e.path in files)) return json(422);
        if (e.sha === null) delete files[e.path];
        else files[e.path] = e.content!;
      }
      const sha = `tree-${this.trees.size}`;
      this.trees.set(sha, files);
      return json(201, { sha });
    }
    if (method === "POST" && path === "/git/commits") {
      return json(201, { sha: this.add({ files: this.trees.get(String(body!.tree))!, parent: (body!.parents as string[])[0]!, message: String(body!.message) }) });
    }
    if (method === "PATCH" && path === `/git/refs/heads/${this.branch}`) {
      const sha = String(body!.sha);
      // Not a fast forward.
      if (body!.force !== false || this.commits.get(sha)?.parent !== this.head) return json(422);
      this.head = sha;
      return json(200, { object: { sha } });
    }
    return json(404);
  }) as unknown as typeof fetch;
}
