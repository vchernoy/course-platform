/** The daily copies of student state on their own branch (lib/log-branch.ts), against a real git repository. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { assertReplaceable, HOLD_DAYS, KEEP_DAYS, listDailyCopies, LOG_BRANCH, muchSmaller, oldestKeptDay, readDailyCopy, writeDailyCopies } from "../lib/log-branch";
import { commitFromLsRemote, githubSources, lsRemotePatterns, sourcesFingerprint } from "../lib/source-fingerprint";
import { validateSourcesContent } from "../lib/sources";
import { FakeGitHubGit } from "./fake-github-git";

const env = { WRITE_TOKEN: "test-token" };
const START = "config/students.yaml";
let tmp: string;
let gh: FakeGitHubGit;

function sources(yaml = "      - repo: acme/users\n        enrollments:\n          tokenEnv: WRITE_TOKEN\n", more = "") {
  fs.writeFileSync(path.join(tmp, "config/sources.yaml"), `customers:\n  - id: acme\n    sources:\n${yaml}${more}`);
}
const deps = () => ({ fetch: gh.fetch, env, projectRoot: tmp });
const write = (day: string, body = `{"day":"${day}"}\n`, customer = "acme") => writeDailyCopies(customer, day, [{ kind: "user-state", body }], deps());
const day = (n: number) => new Date(Date.UTC(2027, 2, n)).toISOString().slice(0, 10);
const commitsOn = (branch: string) => gh.git(["rev-list", "--count", branch]);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "log-branch-")));
  fs.mkdirSync(path.join(tmp, "config"));
  sources();
  gh = new FakeGitHubGit(tmp, "acme/users");
  // The old backup stays on the default branch.
  gh.commit("main", { [START]: "students: []\n", "user-state/backup.json": "{}\n" });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("daily copies on GitHub", () => {
  it("starts the branch with one commit without a parent, and never touches the default branch", async () => {
    const main = gh.head("main");
    assert.deepEqual(await write(day(14)), { result: "created", shrunk: [] });
    assert.deepEqual(gh.files(LOG_BRANCH), ["acme/user-state/2027-03-14.json"]);
    assert.equal(commitsOn(LOG_BRANCH), "1");
    assert.equal(gh.head("main"), main);
    assert.deepEqual(gh.files("main"), [START, "user-state/backup.json"]);
    assert.ok(gh.calls.every((c) => c.auth === "Bearer test-token"));
    // Nothing personal in what a commit list shows.
    assert.equal(gh.git(["log", "-1", "--format=%s", LOG_BRANCH]), "Student state, daily copies (2027-03-14)");
  });

  it("replaces that commit each day and keeps the last seven days", async () => {
    for (let n = 1; n <= 9; n++) await write(day(n));
    assert.equal(commitsOn(LOG_BRANCH), "1");
    assert.deepEqual(gh.files(LOG_BRANCH), [3, 4, 5, 6, 7, 8, 9].map((n) => `acme/user-state/${day(n)}.json`));
    assert.equal(KEEP_DAYS, 7);
    // A second run on the same day replaces that day's copy.
    await write(day(9), '{"again":1}\n');
    assert.equal(gh.files(LOG_BRANCH).length, 7);
    assert.equal(gh.git(["show", `${LOG_BRANCH}:acme/user-state/${day(9)}.json`]), '{"again":1}');
    // After a pause, only copies of the last seven days stay.
    await write(day(14));
    assert.deepEqual(gh.files(LOG_BRANCH), [8, 9, 14].map((n) => `acme/user-state/${day(n)}.json`));
    assert.equal(oldestKeptDay(day(14)), day(8));
  });

  it("stores the same content once", async () => {
    await write(day(1), "same\n");
    gh.calls.length = 0;
    await write(day(2), "same\n");
    assert.ok(!gh.calls.some((c) => c.path === "/git/blobs"));
    assert.equal(gh.files(LOG_BRANCH).length, 2);
  });

  it("neither the fingerprint nor what a build clones changes", async () => {
    const config = validateSourcesContent({ customers: [{ id: "acme", sources: [{ repo: "acme/users", enrollments: { tokenEnv: "WRITE_TOKEN" } }] }] });
    // As scripts/sources-fingerprint.ts and scripts/sync-sources.ts do it.
    const fingerprint = () =>
      sourcesFingerprint(
        githubSources(config).map((s) => {
          const out = gh.git(["ls-remote", gh.dir, ...lsRemotePatterns(s.ref)]);
          return { repo: s.repo, ref: s.ref, sha: commitFromLsRemote(out, s.ref) };
        })
      );
    const clone = (name: string) => {
      gh.git(["clone", "--depth", "1", "--quiet", `file://${gh.dir}`, path.join(tmp, name)], undefined, tmp);
      const dir = path.join(tmp, name);
      return { commit: gh.git(["rev-parse", "HEAD"], undefined, dir), files: gh.git(["ls-files"], undefined, dir), refs: gh.git(["for-each-ref", "--format=%(refname)"], undefined, dir) };
    };
    const before = [fingerprint(), clone("before")];
    await write(day(1));
    await write(day(2));
    assert.deepEqual([fingerprint(), clone("after")], before);
    assert.ok(!clone("again").refs.includes(LOG_BRANCH));
    // The same check does notice a commit on the branch the site is built from.
    gh.commit("main", { [START]: "students: [x]\n" });
    assert.notEqual(fingerprint(), before[0]);
  });

  it("says when a copy is much smaller than one still kept, and keeps the larger ones", async () => {
    const big = `${"x".repeat(5000)}\n`;
    await write(day(1), big);
    assert.deepEqual((await write(day(2), `${"x".repeat(4000)}\n`)).shrunk, []);
    assert.deepEqual((await write(day(3), "{}\n")).shrunk, ["user-state"]);
    // Compared with the largest kept copy, not only with yesterday's: it goes on until that one is dropped.
    assert.deepEqual((await write(day(4), "{}\n")).shrunk, ["user-state"]);
    assert.equal(gh.git(["show", `${LOG_BRANCH}:acme/user-state/${day(1)}.json`]), big.trim());
    // Held past its seven days while that lasts (below).
    assert.deepEqual((await write(day(11), "{}\n")).shrunk, ["user-state"]);
    assert.equal(muchSmaller(100, 400), false, "a few hundred bytes are a few entries");
  });

  const own = () => gh.files(LOG_BRANCH).map((f) => Number(f.slice(-7, -5)) + (f.includes("-04-") ? 31 : 0));
  const size = (n: number) => `${"x".repeat(n)}\n`;

  it("holds the last good copy, and only that one, until the size recovers", async () => {
    await write(day(1), size(5200));
    await write(day(2), size(5100)); // a few people less: just as good, and newer
    await write(day(3), size(3000)); // already a loss
    for (let n = 4; n <= 8; n++) await write(day(n), "{}\n");
    assert.deepEqual(own(), [2, 3, 4, 5, 6, 7, 8]);
    for (let n = 9; n <= 14; n++) assert.deepEqual((await write(day(n), "{}\n")).shrunk, ["user-state"]);
    assert.deepEqual(own(), [2, 8, 9, 10, 11, 12, 13, 14]);
    assert.equal(gh.git(["show", `${LOG_BRANCH}:acme/user-state/${day(2)}.json`]), size(5100).trim());
    // Restored.
    assert.deepEqual((await write(day(15), size(4900))).shrunk, []);
    assert.deepEqual(own(), [9, 10, 11, 12, 13, 14, 15]);
  });

  it("holds it for thirty days at most, also over a pause of the job", async () => {
    await write(day(1), size(5000));
    await write(day(20), "{}\n");
    assert.deepEqual(own(), [1, 20]);
    assert.deepEqual((await write(day(HOLD_DAYS), "{}\n")).shrunk, ["user-state"]);
    assert.deepEqual(own(), [1, 30]);
    assert.deepEqual((await write(day(HOLD_DAYS + 1), "{}\n")).shrunk, []);
    assert.deepEqual(own(), [30, 31]);
  });

  it("holds the last copy of a kind that couldn't be copied since", async () => {
    const both = (d: string) => writeDailyCopies("acme", d, [{ kind: "user-state", body: "{}\n" }, { kind: "course-log", body: size(2000) }], deps());
    await both(day(1));
    await both(day(2));
    for (let n = 3; n <= 12; n++) assert.deepEqual((await write(day(n), "{}\n")).shrunk, []);
    assert.deepEqual(gh.files(LOG_BRANCH).filter((f) => f.includes("course-log")), [`acme/course-log/${day(2)}.json`]);
  });

  it("what was due to be deleted is no loss; the rest still is", async () => {
    const line = (who: string) => `${who} ${"x".repeat(200)}\n`;
    const people = Array.from({ length: 30 }, (_, i) => line(`p${i}`));
    let over = 0;
    const copy = (d: string, body: string) =>
      writeDailyCopies("acme", d, [{ kind: "course-log", body, withoutExpired: (older) => older.split(/(?<=\n)/).filter((l) => !people.slice(0, over).includes(l)).join("") }], deps());
    await copy(day(1), people.join(""));
    // A class of 25 expires together: quiet, and nothing is held.
    over = 25;
    gh.calls.length = 0;
    assert.deepEqual((await copy(day(2), people.slice(25).join(""))).shrunk, []);
    assert.equal(gh.calls.filter((c) => c.method === "GET" && c.path.startsWith("/git/blobs/")).length, 1);
    assert.deepEqual((await copy(day(3), people.slice(25).join(""))).shrunk, []);
    assert.deepEqual((await copy(day(8), people.slice(25).join(""))).shrunk, []);
    assert.deepEqual(own(), [2, 3, 8]);
    // Then the five that are left are lost.
    assert.deepEqual((await copy(day(9), "")).shrunk, ["course-log"]);
    // An older copy that can't be read counts whole.
    gh.before = (method, p) => (method === "GET" && p.startsWith("/git/blobs/") ? new Response("{}", { status: 500 }) : undefined);
    over = 30;
    assert.deepEqual((await copy(day(10), "")).shrunk, ["course-log"]);
  });

  it("another customer's run never drops a copy that is held", async () => {
    const other = "  - id: other\n    sources:\n      - repo: acme/users\n        path: other\n        enrollments:\n          tokenEnv: WRITE_TOKEN\n";
    sources(undefined, other);
    await write(day(1), size(5000));
    await write(day(9), "{}\n");
    await write(day(9), "{}\n", "other");
    assert.deepEqual(gh.files(LOG_BRANCH), [`acme/user-state/${day(1)}.json`, `acme/user-state/${day(9)}.json`, `other/user-state/${day(9)}.json`]);
    // Of a customer that is gone from sources.yaml, only the last seven days stay.
    sources();
    await write(day(20), "{}\n");
    assert.deepEqual(gh.files(LOG_BRANCH), [`acme/user-state/${day(1)}.json`, `acme/user-state/${day(20)}.json`]);
  });

  it("keeps another customer's copies when both share a repository", async () => {
    sources(undefined, "  - id: other\n    sources:\n      - repo: Acme/Users\n        path: other\n        enrollments:\n          tokenEnv: WRITE_TOKEN\n");
    await write(day(1));
    // The fake knows the repository by one spelling; GitHub takes both.
    const other = { ...deps(), fetch: ((u: string, i?: RequestInit) => gh.fetch(u.replace("Acme/Users", "acme/users"), i)) as typeof fetch };
    await writeDailyCopies("other", day(2), [{ kind: "user-state", body: "{}\n" }], other);
    await write(day(2));
    assert.deepEqual(gh.files(LOG_BRANCH), ["acme/user-state/2027-03-01.json", "acme/user-state/2027-03-02.json", "other/user-state/2027-03-02.json"]);
    assert.deepEqual((await listDailyCopies("acme", deps())).map((c) => c.path), ["acme/user-state/2027-03-02.json", "acme/user-state/2027-03-01.json"]);
    assert.equal(await readDailyCopy((await listDailyCopies("acme", deps()))[1]!, deps()), '{"day":"2027-03-01"}\n');
  });
});

describe("what is refused, before anything is written", () => {
  const refused = async (re: RegExp) => {
    const heads = [gh.head("main"), gh.head(LOG_BRANCH)];
    await assert.rejects(write(day(20)), re);
    assert.deepEqual(gh.writes, []);
    assert.deepEqual([gh.head("main"), gh.head(LOG_BRANCH)], heads);
  };

  it("a repository that isn't private", async () => {
    gh.private = false;
    await refused(/not private/);
  });

  it("the default branch, or one that isn't known", async () => {
    gh.defaultBranch = LOG_BRANCH;
    await refused(/it is the default branch/);
    gh.defaultBranch = undefined;
    await refused(/default branch isn't known/);
  });

  it("the branch a source is built from, of any customer and however it is written", async () => {
    for (const ref of [LOG_BRANCH, `heads/${LOG_BRANCH}`, `refs/heads/${LOG_BRANCH}`]) {
      sources(undefined, `  - id: other\n    sources:\n      - repo: ACME/users\n        ref: ${ref}\n`);
      await refused(/source other\/acme-users is built from it/);
    }
    sources(`      - repo: acme/users\n        ref: ${LOG_BRANCH}\n        enrollments:\n          tokenEnv: WRITE_TOKEN\n`);
    await refused(/source acme\/acme-users is built from it/);
  });

  it("any other branch name", () => {
    const config = validateSourcesContent({ customers: [{ id: "acme", sources: [{ repo: "acme/users" }] }] });
    assert.doesNotThrow(() => assertReplaceable(LOG_BRANCH, "acme/users", "main", config));
    for (const b of ["main", "Student-Log", "student-log2", ""]) assert.throws(() => assertReplaceable(b, "acme/users", "trunk", config), /only student-log is ever replaced/);
  });

  it("a branch of that name with anything else on it", async () => {
    gh.commit(LOG_BRANCH, { "acme/user-state/2027-03-19.json": "{}\n", "notes.md": "mine\n" });
    await refused(/holds files that aren't daily copies/);
  });

  it("a missing token", async () => {
    await assert.rejects(writeDailyCopies("acme", day(1), [{ kind: "user-state", body: "{}" }], { ...deps(), env: {} }), /WRITE_TOKEN is not set/);
    assert.deepEqual(gh.calls, []);
  });

  it("a branch that can't be read (nothing is replaced blindly)", async () => {
    await write(day(1));
    gh.calls.length = 0;
    gh.before = (method, p) => (method === "GET" && p.startsWith("/git/ref/") ? new Response("{}", { status: 500 }) : undefined);
    await refused(/reading the branch failed for acme\/users \(HTTP 500\)/);
  });

  it("a failure on the way leaves the old copies as they were", async () => {
    await write(day(1));
    const head = gh.head(LOG_BRANCH);
    gh.before = (method) => (method === "PATCH" ? new Response("{}", { status: 422 }) : undefined);
    await assert.rejects(write(day(2)), /replacing the branch failed for acme\/users \(HTTP 422\)/);
    assert.equal(gh.head(LOG_BRANCH), head);
  });
});

describe("daily copies in a folder source", () => {
  it("writes, keeps seven days and leaves other files alone", async () => {
    sources("      - dir: users\n        enrollments: true\n");
    fs.mkdirSync(path.join(tmp, "users", LOG_BRANCH), { recursive: true });
    fs.writeFileSync(path.join(tmp, "users", LOG_BRANCH, "notes.md"), "mine");
    assert.equal((await write(day(1), "x".repeat(3000))).result, "created");
    const second = await write(day(7), "{}");
    assert.deepEqual(second, { result: "replaced", shrunk: ["user-state"] });
    await write(day(8), "{}");
    // The first is the last good one, so it is held until the size recovers.
    const files = () => fs.readdirSync(path.join(tmp, "users", LOG_BRANCH, "acme/user-state"));
    assert.deepEqual(files(), ["2027-03-01.json", "2027-03-07.json", "2027-03-08.json"]);
    await write(day(8), "x".repeat(2900));
    assert.deepEqual(files(), ["2027-03-07.json", "2027-03-08.json"]);
    await write(day(8), "{}");
    assert.ok(fs.existsSync(path.join(tmp, "users", LOG_BRANCH, "notes.md")));
    const copies = await listDailyCopies("acme", deps());
    assert.deepEqual(copies.map((c) => c.day), [day(8), day(7)]);
    assert.equal(await readDailyCopy(copies[0]!, deps()), "{}");
    assert.deepEqual(gh.calls, []);
  });
});

describe("scripts/restore-user-state.ts", () => {
  const run = (...args: string[]) => {
    const root = process.cwd();
    const clean: Record<string, string | undefined> = { ...process.env };
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete clean[k];
    return spawnSync(path.join(root, "node_modules/.bin/tsx"), ["--tsconfig", path.join(root, "tsconfig.json"), path.join(root, "scripts/restore-user-state.ts"), ...args], {
      cwd: tmp,
      encoding: "utf8",
      env: clean as NodeJS.ProcessEnv,
    });
  };

  it("lists the copies, checks the one asked for, and still takes an old backup file", async () => {
    sources("      - dir: users\n        enrollments: true\n");
    fs.mkdirSync(path.join(tmp, "users"));
    const backup = '{"version":1,"customer":"acme","people":[]}';
    await write(day(1), backup);
    await write(day(2), "{}");
    const listed = run("--customer", "acme");
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /2027-03-02 {2}user-state {2}2 bytes\n {2}2027-03-01 {2}user-state/);
    // Checked before Redis is even looked for.
    assert.match(run("--customer", "acme", "--day", day(2)).stderr, /not a user state backup/);
    assert.match(run("--customer", "acme", "--day", day(5)).stderr, /no copy of 2027-03-05/);
    assert.match(run("--customer", "acme", "--day", day(1)).stderr, /Redis is not configured/);
    fs.writeFileSync(path.join(tmp, "backup.json"), backup);
    assert.match(run("backup.json").stderr, /Redis is not configured/);
    assert.match(run("--day", day(1)).stderr, /usage:/);
    // A file that doesn't parse is never quoted (#408).
    fs.writeFileSync(path.join(tmp, "broken.json"), "student@example.com {");
    assert.equal(run("broken.json").stderr, "restore-user-state: the file is not JSON\n");
    // A copy of the course logs is told apart by its content, and checked the same way.
    fs.writeFileSync(path.join(tmp, "log.json"), '{"version":1,"kind":"course-log","customer":"acme","logs":[]}');
    assert.match(run("log.json").stderr, /Redis is not configured/);
    fs.writeFileSync(path.join(tmp, "log.json"), '{"version":9,"kind":"course-log"}');
    assert.match(run("log.json").stderr, /not a course log copy/);
  });
});
