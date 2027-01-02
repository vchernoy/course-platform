/** A real git repository in a temporary folder, for tests of the history trim. Commits are written part by part, so a test decides everything in them. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** A file's text, or its mode and text (100755 is executable; 120000 is a symbolic link, its text the target). */
type Files = Record<string, string | { mode: string; text: string }>;

export type NewCommit = {
  files?: Files;
  /** Ids. Without it: the commit made before this one. */
  parents?: string[];
  /** How long ago it was committed. */
  days: number;
  author?: string;
  message?: string | Buffer;
  /** More header lines, after the committer. */
  headers?: string;
};

const DAY = 86_400;

export const secondsAgo = (days: number) => Math.floor(Date.now() / 1000) - days * DAY;

export class HistoryRepo {
  readonly dir: string;
  private readonly index: string;
  private last?: string;

  constructor(tmp: string, name = "records.git") {
    this.dir = path.join(tmp, name);
    this.index = path.join(tmp, `${name}.index`);
    execFileSync("git", ["init", "--bare", "-q", "-b", "main", this.dir]);
  }

  /** Git's answer, byte by byte. */
  raw(args: string[], input: string | Buffer = ""): Buffer {
    return execFileSync("git", [`--git-dir=${this.dir}`, ...args], { input, env: { ...process.env, GIT_INDEX_FILE: this.index } });
  }

  git(args: string[], input: string | Buffer = ""): string {
    return this.raw(args, input).toString().trim();
  }

  private tree(files: Files): string {
    fs.rmSync(this.index, { force: true });
    const lines = Object.entries(files).map(([name, file]) => {
      const { mode, text } = typeof file === "string" ? { mode: "100644", text: file } : file;
      return `${mode} ${this.git(["hash-object", "-w", "--stdin"], text)}\t${name}\0`;
    });
    this.git(["update-index", "-z", "--index-info"], lines.join(""));
    return this.git(["write-tree"]);
  }

  /** Writes a commit and returns its id. No branch has it yet: see `set`. */
  commit({ files = {}, parents = this.last ? [this.last] : [], days, author = "Ann Teacher <ann@example.com>", message = "Change\n", headers = "" }: NewCommit): string {
    // The author's date is an hour earlier, and both have a time zone of their own.
    const head = [
      `tree ${this.tree(files)}`,
      ...parents.map((p) => `parent ${p}`),
      `author ${author} ${secondsAgo(days) - 3600} +0530`,
      `committer Records Bot <bot@example.com> ${secondsAgo(days)} -0800`,
    ].join("\n");
    this.last = this.git(["hash-object", "-t", "commit", "-w", "--stdin"], Buffer.concat([Buffer.from(`${head}\n${headers}\n`), Buffer.from(message)]));
    return this.last;
  }

  /** A new history with one commit for each number of days, the files different in each; the branch then has the last. */
  line(days: number[], branch = "main"): string[] {
    this.last = undefined;
    const ids = days.map((d) => this.commit({ days: d, files: { "students.yaml": `changed ${d} days ago` } }));
    this.set(branch, ids.at(-1)!);
    return ids;
  }

  set(branch: string, id: string): void {
    this.git(["update-ref", `refs/heads/${branch}`, id]);
  }

  head(branch = "main"): string {
    return this.git(["rev-parse", `refs/heads/${branch}`]);
  }

  /** Every branch and tag with its commit. */
  refs(): string {
    return this.git(["for-each-ref"]);
  }

  /** The commits of a branch, oldest first. */
  history(branch = "main"): string[] {
    return this.git(["rev-list", "--topo-order", "--reverse", `refs/heads/${branch}`]).split("\n");
  }

  filesOf(id: string): string {
    return this.git(["rev-parse", `${id}^{tree}`]);
  }

  parentsOf(id: string): string[] {
    return this.git(["rev-list", "--parents", "-1", id]).split(" ").slice(1);
  }

  /** The commit's bytes without the lines that name its parents. */
  withoutParents(id: string): string {
    return this.raw(["cat-file", "commit", id]).toString("latin1").replace(/^parent .*\n/gm, "");
  }
}

/**
 * Puts a program named `git` before the real one, for one test: it writes down how it was called in
 * `calls`, runs `script` (shell; "$real" is the real git) and then the real git.
 */
export function watchGit(tmp: string, script = ""): { env: { PATH: string }; calls: () => string } {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
  const log = path.join(bin, "calls");
  fs.writeFileSync(log, "");
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nreal='${real}'\necho "$*" >> '${log}'\n${script}\nexec "$real" "$@"\n`, { mode: 0o755 });
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, calls: () => fs.readFileSync(log, "utf8") };
}
