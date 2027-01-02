/** The command scripts/trim-users-history.ts: its arguments, what it prints, and stopping it. What it does to a history: tests/history-trim.test.ts. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { readArguments, USAGE } from "../lib/history-trim/options";
import { HistoryRepo, watchGit } from "./history-repo";

const repoRoot = process.cwd();
/** Node with tsx inside, not the program `tsx`: that one kills the script when it doesn't answer a signal within 60 ms, as on a busy machine. */
const node = ["--import", pathToFileURL(path.join(repoRoot, "node_modules", "tsx", "dist", "loader.mjs")).href];
const script = path.join(repoRoot, "scripts", "trim-users-history.ts");

/** In every file name, author, message and folder below: none of it may be printed. */
const PRIVATE = /jane|secret|example\.com/i;

let tmp: string;
let work: string;
let repo: HistoryRepo;

/** Runs the command in a process group of its own; `during` gets the group's id, to stop it as Ctrl+C does. */
function run(args: string[], env: Record<string, string> = {}, during?: (group: number) => void) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [...node, script, ...args], {
      cwd: tmp,
      detached: true,
      env: { ...process.env, TMPDIR: work, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
    });
    const text = { out: "", err: "" };
    child.stdout.on("data", (d) => (text.out += d));
    child.stderr.on("data", (d) => (text.err += d));
    child.on("close", (status) => {
      assert.doesNotMatch(text.out + text.err, PRIVATE);
      assert.deepEqual(fs.readdirSync(work).filter((name) => name.startsWith("history-trim-")), [], "the temporary copy is removed");
      resolve({ status, ...text });
    });
    during?.(child.pid!);
  });
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trim-users-history-secret-"));
  work = path.join(tmp, "work");
  fs.mkdirSync(work);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

beforeEach(() => {
  repo = new HistoryRepo(fs.mkdtempSync(path.join(tmp, "repo-")));
  const person = (n: number) => ({ files: { "config/jane@example.com.yaml": `email: jane@example.com ${n}` }, author: "Jane <jane@example.com>", message: `Enroll jane@example.com ${n}\n` });
  for (const days of [800, 400, 20]) repo.set("main", repo.commit({ days, ...person(days) }));
  repo.set("jane-secret", repo.head());
});

describe("the arguments of trim-users-history", () => {
  const ADDRESS = "git@github.com:acme/records.git";
  const main = ["--branch", "main"];

  it("are an address, a branch, and maybe the months and --push", () => {
    const usual = { repository: ADDRESS, branch: "main", months: 12, push: false, dropSideCommits: false };
    assert.deepEqual(readArguments([ADDRESS, ...main]), usual);
    assert.deepEqual(readArguments([ADDRESS, ...main, "--dry-run"]), usual);
    assert.equal(readArguments([ADDRESS, ...main, "--push", "--drop-side-commits"]).dropSideCommits, true);
    assert.deepEqual(readArguments(["--push", "--months=6", ...main, "ssh://git@localhost/a@b.git"]), { repository: "ssh://git@localhost/a@b.git", branch: "main", months: 6, push: true, dropSideCommits: false });
    assert.equal(readArguments(["https://localhost/a@b.git", ...main, "--months", "120"]).months, 120);
  });

  const wrong: Record<string, string[][]> = {
    "no address or no branch": [[], [ADDRESS], main, ["", ...main], [ADDRESS, "--branch="]],
    "more than one address, an unknown option, both --push and --dry-run": [[ADDRESS, ADDRESS, ...main], [ADDRESS, ...main, "--force"], [ADDRESS, ...main, "--push", "--dry-run"]],
    'a value that starts with "-"': [["--upload-pack=x", ...main], [...main, "--", "--upload-pack=x"], [ADDRESS, "--branch=-x"], [ADDRESS, "--branch", "--push"]],
    "months that aren't a whole number from 6 to 120": ["5", "121", "0", "-12", "1e1", "12.5", "x", ""].map((m) => [ADDRESS, ...main, `--months=${m}`]),
    "a password or token in the address": [["https://x:y@localhost/a.git", ...main], ["HTTPS://x@localhost/a.git", ...main]],
  };
  for (const [what, lists] of Object.entries(wrong)) {
    it(`refuses ${what}`, () => {
      for (const args of lists) assert.throws(() => readArguments(args), { message: USAGE }, args.join(" "));
    });
  }
});

describe("scripts/trim-users-history.ts", () => {
  it("only says what it would do, unless it gets --push", async () => {
    const refs = repo.refs();
    for (const flags of [[], ["--dry-run"]]) {
      const r = await run([repo.dir, "--branch", "main", ...flags]);
      assert.equal(r.status, 0, r.err);
      assert.match(r.out, /commits: 3, dated \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d\n/);
      assert.match(r.out, /older than \d{4}-\d\d-\d\d: 2, which become one starting commit dated \d{4}-\d\d-\d\d\n/);
      assert.match(r.out, /later commits that stay: 1\n/);
      assert.match(r.out, /checked: the files are the same as before/);
      assert.match(r.out, /note: other branches and tags with older commits: 1\./);
      assert.match(r.out, /dry run: nothing was pushed\. Run it again with --push/);
      assert.equal(repo.refs(), refs);
    }

    const pushed = await run([repo.dir, "--branch", "main", "--push"]);
    assert.equal(pushed.status, 0, pushed.err);
    assert.match(pushed.out, /done: the branch has the shorter history now\n$/);
    assert.doesNotMatch(pushed.out, /dry run/);
    assert.equal(repo.history().length, 2);

    const again = await run([repo.dir, "--branch", "main", "--push"]);
    assert.match(again.out, /nothing to do: no older history on this branch\n$/);
    assert.doesNotMatch(again.out, /starting commit/);
  });

  it("refuses wrong arguments without calling git", async () => {
    const git = watchGit(tmp);
    for (const args of [[], [repo.dir, "--branch", "main", "--jane"], ["https://jane:secret@localhost/records.git", "--branch", "main"]]) {
      const r = await run(args, git.env);
      assert.deepEqual([r.status, r.out, r.err], [1, "", `trim-users-history: ${USAGE}\n`]);
    }
    assert.equal(git.calls(), "");
  });

  it("says in its own words what failed, never in git's", async () => {
    const missing = await run([path.join(tmp, "jane@example.com.git"), "--branch", "main"]);
    assert.deepEqual([missing.status, missing.err], [1, "trim-users-history: the repository could not be copied. Check its address and that your own Git access can read it\n"]);
    const branch = await run([repo.dir, "--branch", "jane"]);
    assert.deepEqual([branch.status, branch.err], [1, "trim-users-history: the repository has no such branch\n"]);
    // A name that git would read as an older commit of a branch isn't a branch.
    assert.equal((await run([repo.dir, "--branch", "main~1", "--push"])).err, branch.err);

    const loud = watchGit(tmp, `case " $* " in *" rev-list "*) echo 'fatal: bad object jane@example.com.yaml' >&2; exit 128;; esac`);
    assert.equal((await run([repo.dir, "--branch", "main"], loud.env)).err, "trim-users-history: the history could not be read\n");
    assert.equal((await run([repo.dir, "--branch", "main"], { PATH: tmp })).err, "trim-users-history: git isn't installed\n");
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    it(`${signal} stops it before the push and removes the copy`, async () => {
      const refs = repo.refs();
      const reached = path.join(tmp, `reached-${signal}`);
      const git = watchGit(tmp, `case " $* " in *" rev-list "*) touch '${reached}'; sleep 30;; esac`);
      const r = await run([repo.dir, "--branch", "main", "--push"], git.env, (group) => {
        const wait = setInterval(() => {
          if (!fs.existsSync(reached)) return;
          clearInterval(wait);
          process.kill(-group, signal);
        }, 20).unref();
      });
      assert.deepEqual([r.status, r.err], [1, "trim-users-history: stopped\n"]);
      assert.equal(repo.refs(), refs);
      assert.doesNotMatch(git.calls(), /push/);
    });
  }
});
