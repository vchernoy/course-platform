/** Trimming old history (lib/history-trim) on real repositories in a temporary folder. The command itself: tests/trim-users-history-script.test.ts. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { trimHistory, type TrimOptions } from "../lib/history-trim";
import { HistoryRepo, watchGit } from "./history-repo";

const environment = { ...process.env };
let tmp: string;
let work: string;
let repo: HistoryRepo;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "history-trim-test-"));
  work = path.join(tmp, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(tmp, "gitconfig"), "[clone]\n\tdefaultRemoteName = upstream\n");
  Object.assign(process.env, { TMPDIR: work, GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });
  repo = new HistoryRepo(tmp);
});

afterEach(() => {
  // Whatever the test did: no copy of the repository is left.
  const left = fs.readdirSync(work);
  for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
  Object.assign(process.env, environment);
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.deepEqual(left, []);
});

const trim = (options: Partial<TrimOptions> = {}) =>
  trimHistory({ repository: repo.dir, branch: "main", months: 12, push: false, dropSideCommits: false, now: new Date(), signal: new AbortController().signal, ...options });

describe("history trim", () => {
  it("replaces older history by one commit, with the same files now and in every later commit", async () => {
    const old = repo.line([800, 600, 400, 300, 20, 1]);
    const r = await trim({ push: true });
    assert.deepEqual([r.outcome, r.commits, r.older, r.stay, r.leftOut, r.olderDates], ["pushed", 6, 3, 3, 0, 0]);

    const now = repo.history();
    assert.equal(now.length, 4);
    assert.deepEqual(now.map((id) => repo.filesOf(id)), old.slice(2).map((id) => repo.filesOf(id)));
    assert.deepEqual(now.map((id) => repo.parentsOf(id)), [[], [now[0]], [now[1]], [now[2]]]);
    assert.ok(!now.some((id) => old.includes(id)));
    // The start has the files and the date of the last older commit, and nothing of who wrote it.
    assert.equal(repo.git(["log", "-1", "--format=%cs %at %an <%ae>%n%B", now[0]!]), `${r.startDay} ${repo.git(["log", "-1", "--format=%ct", old[2]!])} History trim <history-trim@invalid>\nStart of the history that was kept`);
  });

  it("without push changes nothing, and never calls git push", async () => {
    repo.line([800, 400, 20]);
    const before = repo.refs();
    const git = watchGit(tmp);
    Object.assign(process.env, git.env);
    const r = await trim();
    assert.deepEqual([r.outcome, r.older, r.stay], ["dry run", 2, 1]);
    assert.equal(repo.refs(), before);
    assert.match(git.calls(), /clone/);
    assert.doesNotMatch(git.calls(), /push/);
  });

  it("keeps authors, dates, messages and every kind of file byte by byte", async () => {
    const files = {
      "a folder/name with spaces.yaml": "1",
      "config/имя – café.yaml": "2",
      'odd\n"name"\\.txt': "3",
      "run.sh": { mode: "100755", text: "#!/bin/sh\n" },
      link: { mode: "120000", text: "a folder/name with spaces.yaml" },
    };
    repo.commit({ days: 500, files });
    repo.commit({ days: 400, files: { ...files, "old.yaml": "x" } });
    const kept = [
      repo.commit({ days: 300, files, message: "# 12 students\n\n#hashtag\n\n\n" }),
      repo.commit({ days: 200, files, message: "", author: "Анна К. <anna@example.com>" }),
      repo.commit({ days: 100, files, message: Buffer.from("Caf\xe9\n", "latin1"), headers: "encoding ISO-8859-1\n" }),
      repo.commit({ days: 50, files: {}, message: "no newline at the end" }),
      repo.commit({ days: 10, files: { ...files, "run.sh": "#!/bin/sh\n" }, message: "tree 1\nparent 2\n\nauthor 3\n" }),
    ];
    repo.set("main", kept.at(-1)!);
    const before = kept.map((id) => repo.withoutParents(id));
    assert.equal((await trim({ push: true })).stay, 5);
    const now = repo.history();
    assert.equal(now.length, 6);
    assert.deepEqual(now.slice(1).map((id) => repo.withoutParents(id)), before);
    assert.match(repo.git(["ls-tree", "-r", now[1]!]), /^120000 [^]*^100755 /m);
  });

  it("drops a signature, which is for the old parents", async () => {
    repo.commit({ days: 500 });
    repo.commit({ days: 400 });
    repo.set("main", repo.commit({ days: 10, headers: "gpgsig -----BEGIN PGP SIGNATURE-----\n \n tree of lines\n -----END PGP SIGNATURE-----\n", message: "Signed\n" }));
    await trim({ push: true });
    assert.match(repo.withoutParents(repo.head()), /^tree \w+\nauthor .*\ncommitter .*\n\nSigned\n$/);
  });

  it("does nothing when the history is shorter than the limit, and nothing more on a second run", async () => {
    repo.line([300]);
    repo.set("main", repo.commit({ days: 20, headers: "gpgsig x\n" }));
    const short = repo.refs();
    const r = await trim({ push: true });
    assert.deepEqual([r.outcome, r.older, r.stay, r.startDay], ["nothing to do", 0, 2, undefined]);
    assert.equal(repo.refs(), short);

    // One old commit has nothing before it.
    repo.line([400, 20]);
    const oneOld = repo.refs();
    assert.deepEqual([(await trim({ push: true })).outcome, repo.refs()], ["nothing to do", oneOld]);

    repo.line([800, 400, 20]);
    assert.equal((await trim({ push: true })).outcome, "pushed");
    const trimmed = repo.refs();
    assert.deepEqual([(await trim({ push: true })).outcome, repo.refs()], ["nothing to do", trimmed]);
  });

  it("keeps one commit when everything is older", async () => {
    const old = repo.line([800, 600, 400]);
    const r = await trim({ push: true });
    assert.deepEqual([r.outcome, r.older, r.stay], ["pushed", 3, 0]);
    assert.deepEqual(repo.history().map((id) => repo.filesOf(id)), [repo.filesOf(old[2]!)]);
  });

  it("the number of months decides", async () => {
    repo.line([800, 400, 250, 20]);
    assert.deepEqual([(await trim({ months: 6 })).older, (await trim({ months: 24 })).older], [3, 1]);
  });

  it("keeps commits with a wrong old date", async () => {
    repo.line([800, 400, 100, 5000, 20]);
    const r = await trim({ push: true });
    assert.deepEqual([r.older, r.stay, r.olderDates], [2, 3, 1]);
    assert.equal(repo.history().length, 4);
  });

  it("keeps merges of later side branches as merges", async () => {
    const [, start] = repo.line([800, 400]);
    const side = repo.commit({ days: 300, files: { side: "1" } });
    const main = repo.commit({ days: 290, parents: [start!], files: { main: "1" } });
    const merge = repo.commit({ days: 280, parents: [main, side], files: { side: "1", main: "1" } });
    repo.set("main", merge);
    await trim({ push: true });
    const [mainNow, sideNow] = repo.parentsOf(repo.head());
    assert.deepEqual([mainNow!, sideNow!, repo.head()].map((id) => repo.withoutParents(id)), [main, side, merge].map((id) => repo.withoutParents(id)));
    assert.deepEqual(repo.parentsOf(mainNow!), repo.parentsOf(sideNow!));
    assert.equal(repo.history().length, 4);
  });

  it("a merged side branch from before the start goes, with files that were deleted long ago", async () => {
    const first = repo.commit({ days: 800, files: { "gone.yaml": "private" } });
    const start = repo.commit({ days: 400, files: { a: "1" } });
    const late = repo.commit({ days: 200, parents: [first], files: { "gone.yaml": "private", b: "1" } });
    const main = repo.commit({ days: 190, parents: [start], files: { a: "2" } });
    const merge = repo.commit({ days: 180, parents: [main, late], files: { a: "2", b: "1" }, message: "Merge\n" });
    repo.set("main", merge);
    // One of its commits is later than the limit: it goes only if the owner agrees.
    const r = await trim();
    assert.deepEqual([r.outcome, r.older, r.stay, r.leftOut], ["dry run", 2, 2, 1]);
    await assert.rejects(trim({ push: true }), { message: /^nothing was pushed: 1 later commit of side branches would go, .* add --drop-side-commits$/ });
    assert.equal(repo.head(), merge);
    assert.equal((await trim({ push: true, dropSideCommits: true })).outcome, "pushed");
    assert.deepEqual([repo.withoutParents(repo.head()), repo.parentsOf(repo.head()).length], [repo.withoutParents(merge), 1]);
    assert.equal(repo.git(["log", "--format=%H", "main", "--", "gone.yaml"]), "");
  });

  it("touches only the named branch, and counts the others that keep old commits", async () => {
    const [first, , last] = repo.line([800, 400, 20]);
    repo.set("with-old", last!);
    repo.git(["tag", "old-tag", first!]);
    repo.git(["-c", "user.name=T", "-c", "user.email=t@example.com", "tag", "-a", "-m", "x", "old-annotated-tag", first!]);
    repo.git(["tag", "a-file", repo.git(["hash-object", "-w", "--stdin"], "x")]);
    repo.set("student-log", repo.commit({ days: 1, parents: [] }));
    const others = () => repo.refs().split("\n").filter((l) => !l.endsWith("refs/heads/main"));
    const before = others();
    const r = await trim({ push: true });
    assert.deepEqual([r.outcome, r.otherRefs], ["pushed", 3]);
    assert.deepEqual(others(), before);
    // A branch made from the new history doesn't keep the old one.
    for (const name of ["refs/heads/with-old", "refs/tags/old-tag", "refs/tags/old-annotated-tag"]) repo.git(["update-ref", "-d", name]);
    repo.set("new", repo.head());
    assert.equal((await trim()).otherRefs, 0);
  });

  it("stops git at once when it is told to", async () => {
    repo.line([800, 400, 20]);
    const stop = new AbortController();
    const reached = path.join(tmp, "reached");
    Object.assign(process.env, watchGit(tmp, `case " $* " in *" rev-list "*) touch '${reached}'; exec sleep 60;; esac`).env);
    const wait = setInterval(() => fs.existsSync(reached) && stop.abort(), 20).unref();
    const started = Date.now();
    await assert.rejects(trim({ push: true, signal: stop.signal }), /^Error: stopped$/);
    clearInterval(wait);
    assert.ok(Date.now() - started < 30_000);
  });

  it("says that it was stopped also when only git has heard of it", async () => {
    repo.line([800, 400, 20]);
    Object.assign(process.env, watchGit(tmp, `case " $* " in *" rev-list "*) kill -INT $$;; esac`).env);
    await assert.rejects(trim(), /^Error: stopped$/);
  });

  it("ignores variables that point git at another repository", async () => {
    repo.line([800, 400, 20]);
    const other = new HistoryRepo(tmp, "other.git");
    other.line([900, 500, 3]);
    const before = other.refs();
    Object.assign(process.env, { GIT_DIR: other.dir, GIT_OBJECT_DIRECTORY: path.join(other.dir, "objects") });
    const { outcome } = await trim({ push: true });
    delete process.env.GIT_DIR;
    delete process.env.GIT_OBJECT_DIRECTORY;
    assert.deepEqual([outcome, repo.history().length, other.refs()], ["pushed", 2, before]);
  });
});

describe("history trim: a push that must not happen", () => {
  /** Shell lines that put `id` on the branch, as a payment recorded during the run does. */
  const moveBranch = (id: string) => `"$real" --git-dir='${repo.dir}' update-ref refs/heads/main ${id}`;
  const CHANGED = /the branch changed meanwhile, so nothing was replaced and nothing is lost\. Run it again/;

  it("a commit made before the push stops it; the next run keeps that commit", async () => {
    const [, , last] = repo.line([800, 400, 20]);
    const payment = repo.commit({ days: 0, files: { "payment.yaml": "1" } });
    assert.equal(repo.head(), last);
    const { env } = watchGit(tmp, `case " $* " in *" push "*) ${moveBranch(payment)};; esac`);
    Object.assign(process.env, env);
    await assert.rejects(trim({ push: true }), CHANGED);
    assert.equal(repo.head(), payment);
    assert.equal(repo.history().length, 4);

    process.env.PATH = environment.PATH;
    assert.deepEqual([(await trim({ push: true })).stay, repo.history().length], [2, 3]);
    assert.equal(repo.filesOf(repo.head()), repo.filesOf(payment));
  });

  it("so does a commit made during the push, after git has looked at the branch", async () => {
    repo.line([800, 400, 20]);
    const payment = repo.commit({ days: 0, files: { "payment.yaml": "1" } });
    // Git runs this hook between reading the branch and sending the new commits.
    fs.writeFileSync(path.join(tmp, "pre-push"), `#!/bin/sh\nreal=git\n${moveBranch(payment)}\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(tmp, "gitconfig"), `[core]\n\thooksPath = ${tmp}\n`);
    await assert.rejects(trim({ push: true }), CHANGED);
    assert.equal(repo.head(), payment);
  });

  it("a refused push is told apart from a changed branch", async () => {
    repo.line([800, 400, 20]);
    repo.git(["config", "receive.denyNonFastForwards", "true"]);
    const before = repo.refs();
    await assert.rejects(trim({ push: true }), /the push was refused and the branch is as it was\. Check .* forced push/);
    assert.equal(repo.refs(), before);
  });

  it("a push whose answer is lost counts when the branch has the new history", async () => {
    repo.line([800, 400, 20]);
    const { env } = watchGit(tmp, `case " $* " in *" push "*) "$real" "$@"; exit 1;; esac`);
    Object.assign(process.env, env);
    assert.deepEqual([(await trim({ push: true })).outcome, repo.history().length], ["pushed", 2]);
  });

  it("says so when it can't tell what the branch has", async () => {
    repo.line([800, 400, 20]);
    const { env } = watchGit(tmp, `case " $* " in *" push "*|*" ls-remote "*) exit 1;; esac`);
    Object.assign(process.env, env);
    await assert.rejects(trim({ push: true }), /the push didn't finish, and the branch can't be read\. Run it without --push/);
  });

  /** Changes what is written as one of the new commits: the first, second or third. */
  const spoil = (which: number, change: string) =>
    `case " $* " in *" hash-object "*) n=$(($(cat '${tmp}/n' 2>/dev/null || echo 0) + 1)); echo $n > '${tmp}/n'; [ $n = ${which} ] && { sed '${change}' | "$real" "$@"; exit; };; esac`;

  for (const [name, which] of [["starting commit", 1], ["later commit", 2], ["newest version", 3]] as const) {
    it(`other files in the ${name} stop it`, async () => {
      repo.line([800, 400, 300, 20]);
      const before = repo.refs();
      const empty = repo.git(["hash-object", "-t", "tree", "-w", "--stdin"]);
      const git = watchGit(tmp, spoil(which, `1s/.*/tree ${empty}/`));
      Object.assign(process.env, git.env);
      await assert.rejects(trim({ push: true }), /the files before and after are not the same, so nothing was pushed/);
      assert.equal(repo.refs(), before);
      assert.doesNotMatch(git.calls(), /push/);
    });
  }

  it("old history that still hangs on to a new commit stops it", async () => {
    const [first] = repo.line([800, 400, 300, 20]);
    const before = repo.refs();
    const git = watchGit(tmp, spoil(1, `1a parent ${first}`));
    Object.assign(process.env, git.env);
    await assert.rejects(trim({ push: true }), /the new history doesn't have the commits it should, so nothing was pushed/);
    assert.equal(repo.refs(), before);
    assert.doesNotMatch(git.calls(), /push/);
  });
});
