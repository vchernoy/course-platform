import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyContentChanges, CONTENT_CHANGED_MSG, CONTENT_COMMIT_FAILED_MSG, contentChangesBlockedReason } from "../lib/drafts/content-changes";
import { planCreateSitePage, planDeleteSitePage, planHideSitePage } from "../lib/admin-site-page-crud";
import { GIT_SETTINGS_HINT } from "../lib/drafts/publish-messages";
import { commitFilesToGitHub, GitCommitHttpError } from "../lib/drafts/git-commit";
import { loadSite } from "../lib/sites";
import { FakeGitRepo } from "./fake-git-repo";

const FOLDER = "classes/content/sites/s";
const TARGET = { repo: "acme/course", ref: "main", repoPath: FOLDER, tokenEnv: "GITHUB_TOKEN_PUBLISH_ACME" };
const env = { GITHUB_TOKEN_PUBLISH_ACME: "t0ken" };
const YAML = `${FOLDER}/site.yaml`;
const PAGE = `${FOLDER}/pages/new.mdx`;
const OLD = `${FOLDER}/pages/old.mdx`;
const START = { [YAML]: "title: S\r\n", [OLD]: "# Old\n", "config/admins.yaml": "admins: []\n", "README.md": "Hi\n" };
const CREATE = [
  { path: PAGE, expected: null, content: "# New\n" },
  { path: YAML, expected: "title: S\n", content: "title: S2\n" },
];
const commit = (repo: FakeGitRepo, changes: Parameters<typeof commitFilesToGitHub>[1] = CREATE, target = TARGET) =>
  commitFilesToGitHub(target, changes, "Create page s/new from the admin", { fetch: repo.fetch, env });
const isMove = (method: string) => method === "PATCH";

describe("one commit for several files", () => {
  it("writes, adds and deletes together on the branch, and touches nothing else", async () => {
    const repo = new FakeGitRepo(START);
    assert.equal(await commit(repo, [...CREATE, { path: OLD, expected: "# Old\n", content: null }]), "committed");
    assert.deepEqual(repo.files, { [YAML]: "title: S2\n", [PAGE]: "# New\n", "config/admins.yaml": "admins: []\n", "README.md": "Hi\n" });
    assert.deepEqual(repo.log, ["Create page s/new from the admin"]);
    assert.equal(repo.calls.find((c) => isMove(c.method))!.body!.force, false);
  });

  it("without a ref, uses the repository's default branch", async () => {
    const repo = new FakeGitRepo(START, "trunk");
    const { ref: _none, ...target } = TARGET;
    assert.equal(await commit(repo, CREATE, target as typeof TARGET), "committed");
    assert.equal(repo.files[PAGE], "# New\n");
  });

  it("a file that isn't what this build serves: nothing is written", async () => {
    for (const other of [{ [YAML]: "title: Edited\n" }, { [PAGE]: "# Someone's page\n" }, { [YAML]: undefined }]) {
      const repo = new FakeGitRepo(START);
      repo.push(other);
      const { head } = repo;
      assert.equal(await commit(repo), "changed");
      assert.equal(repo.head, head);
      assert.ok(repo.calls.every((c) => c.method === "GET"));
    }
    // Only part of the change is there: not ours to finish.
    const half = new FakeGitRepo({ ...START, [PAGE]: "# New\n" });
    assert.equal(await commit(half), "changed");
    assert.deepEqual(half.log, []);
  });

  it("the branch moved meanwhile: checks again and commits on top of it, keeping the other commit", async () => {
    const repo = new FakeGitRepo(START);
    let once = true;
    repo.before = (method) => {
      if (isMove(method) && once) {
        once = false;
        repo.push({ "README.md": "Hello\n" });
      }
    };
    assert.equal(await commit(repo), "committed");
    assert.deepEqual(repo.log, ["Create page s/new from the admin", "someone else"]);
    assert.equal(repo.files["README.md"], "Hello\n");
    assert.equal(repo.files[PAGE], "# New\n");
  });

  it("the branch moved with a change to the same file: nothing of ours is written", async () => {
    const repo = new FakeGitRepo(START);
    repo.before = (method) => void (isMove(method) && repo.push({ [YAML]: "title: Edited\n" }));
    assert.equal(await commit(repo), "changed");
    assert.deepEqual(repo.log, ["someone else"]);
    assert.equal(repo.files[PAGE], undefined);
  });

  it("a branch that keeps moving: one retry, then it gives up", async () => {
    const repo = new FakeGitRepo(START);
    let n = 0;
    repo.before = (method) => void (isMove(method) && repo.push({ "README.md": `${++n}` }));
    assert.equal(await commit(repo), "changed");
    assert.equal(repo.calls.filter((c) => isMove(c.method)).length, 2);
    assert.equal(repo.files[PAGE], undefined);
  });

  it("the same change twice (a double click) makes one commit, one after the other or at once", async () => {
    const repo = new FakeGitRepo(START);
    assert.equal(await commit(repo), "committed");
    assert.equal(await commit(repo), "committed");
    assert.equal(repo.log.length, 1);

    const both = new FakeGitRepo(START);
    assert.deepEqual(await Promise.all([commit(both), commit(both)]), ["committed", "committed"]);
    assert.equal(both.log.length, 1);
  });

  it("two admins create different pages with the same slug at once: one wins, the other hears it", async () => {
    const repo = new FakeGitRepo(START);
    const other = [{ ...CREATE[0]!, content: "# Another\n" }, { ...CREATE[1]!, content: "title: S3\n" }];
    const results = await Promise.all([commit(repo), commit(repo, other)]);
    assert.deepEqual(results.sort(), ["changed", "committed"]);
    assert.equal(repo.log.length, 1);
  });

  it("a file listed only to be checked must be as expected, and isn't written", async () => {
    const check = { path: OLD, expected: "# Old\n", content: "# Old\n" };
    const repo = new FakeGitRepo({ ...START, [OLD]: "# Old\r\n" });
    assert.equal(await commit(repo, [...CREATE, check]), "committed");
    assert.equal(repo.files[OLD], "# Old\r\n");
    for (const other of ["# Edited\n", undefined]) {
      const changed = new FakeGitRepo(START);
      changed.push({ [OLD]: other });
      assert.equal(await commit(changed, [...CREATE, check]), "changed");
      assert.deepEqual(changed.log, ["someone else"]);
    }
  });

  it("a file that only has to exist may have any text, stays as it is, and is never written that way", async () => {
    const exists = { path: OLD, expected: "# Old\n", content: "# Old\n", anyText: true as const };
    const yaml = CREATE[1]!;
    const repo = new FakeGitRepo(START);
    repo.push({ [OLD]: "# Newer\n" });
    assert.equal(await commit(repo, [exists, yaml]), "committed");
    assert.equal(repo.files[OLD], "# Newer\n");
    assert.equal(await commit(repo, [exists, yaml]), "committed");
    assert.equal(repo.log.length, 2);
    // Gone, also when it goes between the check and the commit; and the other file is compared as always.
    const gone = new FakeGitRepo(START);
    gone.push({ [OLD]: undefined });
    assert.equal(await commit(gone, [exists, yaml]), "changed");
    const going = new FakeGitRepo(START);
    going.before = (method) => void (isMove(method) && going.files[OLD] && going.push({ [OLD]: undefined }));
    assert.equal(await commit(going, [exists, yaml]), "changed");
    const edited = new FakeGitRepo(START);
    edited.push({ [YAML]: "title: Edited\n" });
    assert.equal(await commit(edited, [exists, yaml]), "changed");
    for (const r of [gone, going, edited]) assert.deepEqual(r.log, ["someone else"]);
    // Not a way to write over, create or delete a file without comparing it.
    for (const change of [{ expected: "# Old\n", content: "x" }, { expected: null, content: "x" }, { expected: "# Old\n", content: null }, { expected: null, content: null }]) {
      const none = new FakeGitRepo(START);
      await assert.rejects(commit(none, [{ path: OLD, ...change, anyText: true }]), /isn't written/);
      assert.deepEqual(none.calls, []);
    }
  });

  it("a failure at any step leaves the branch as it was", async () => {
    for (const step of ["/git/ref/heads/main", `/contents/${YAML}`, "/git/trees", "/git/commits", "/git/refs/heads/main"]) {
      for (const status of [403, 422, 500]) {
        const repo = new FakeGitRepo(START);
        const { head } = repo;
        repo.before = (_method, p) => (p.startsWith(step) ? new Response("{}", { status }) : undefined);
        await assert.rejects(commit(repo), (error) => error instanceof GitCommitHttpError && error.status === status && error.message.includes(`HTTP ${status}`), step);
        assert.equal(repo.head, head);
      }
    }
  });

  it("an answer that got lost: the branch itself tells whether the commit is there", async () => {
    const arrived = new FakeGitRepo(START);
    const real = arrived.fetch;
    const lost = (async (url: string, init?: RequestInit) => {
      const res = await real(url, init);
      if (init?.method === "PATCH") throw new Error("socket hang up");
      return res;
    }) as typeof fetch;
    assert.equal(await commitFilesToGitHub(TARGET, CREATE, "m", { fetch: lost, env }), "committed");
    assert.equal(arrived.log.length, 1);

    const never = new FakeGitRepo(START);
    never.before = (method) => {
      if (isMove(method)) throw new Error("socket hang up");
    };
    await assert.rejects(commit(never), /no answer/);
    assert.deepEqual(never.log, []);
  });

  it("only files inside the course's or site's own folder", async () => {
    const repo = new FakeGitRepo(START);
    for (const file of ["config/admins.yaml", "classes/content/sites/other/site.yaml", `${FOLDER}/../other/site.yaml`, `${FOLDER}-x/site.yaml`, `${FOLDER}//site.yaml`, FOLDER, `${FOLDER}/a\\..\\b`]) {
      await assert.rejects(commit(repo, [{ path: file, expected: null, content: "x" }]), /outside/, file);
    }
    for (const repoPath of ["config", "", "classes", "classes/content/sites", "classes/content/sites/s/pages"]) {
      await assert.rejects(commit(repo, [{ path: `${repoPath}/a.yaml`, expected: null, content: "x" }], { ...TARGET, repoPath }), /outside/, repoPath);
    }
    await assert.rejects(commit(repo, []), /nothing to commit/);
    await assert.rejects(commitFilesToGitHub(TARGET, CREATE, "m", { fetch: repo.fetch, env: {} }), /not set/);
    assert.deepEqual(repo.calls, []);
  });
});

describe("site pages on a source that publishes to GitHub", () => {
  const cwd = process.cwd();
  const vercel = process.env.VERCEL;
  let tmp: string;
  const SITE_YAML = "# keep\ntitle: S\nvisibility: public\nnavigation:\n  - { title: Old, page: old }\npages:\n  old: { language: ru }\n";
  const root = () => path.join(tmp, "external-content/acme/acme-course/classes");
  const local = (file: string) => path.join(root(), "content/sites/s", file);
  const repoFiles = () => ({ [YAML]: SITE_YAML, [OLD]: "# Old\n", [`${FOLDER}/pages/index.mdx`]: "# Home\n" });
  const quiet = () => {};

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "content-changes-")));
    const put = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    put(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - repo: acme/course\n        path: classes\n        ref: main\n        publish: { tokenEnv: GITHUB_TOKEN_PUBLISH_ACME }\n      - repo: acme/other\n");
    for (const [file, text] of Object.entries(repoFiles())) put(local(path.relative(FOLDER, file)), text);
    put(path.join(tmp, "external-content/acme/acme-other/content/sites/t/site.yaml"), "title: T\nnavigation: []\n");
    process.chdir(tmp);
    process.env.VERCEL = "1";
  });
  afterEach(() => {
    process.chdir(cwd);
    if (vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = vercel;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const planned = (plan: ReturnType<typeof planCreateSitePage>) => {
    assert.ok(plan.ok);
    return plan.changes;
  };

  it("creates a hidden page and deletes one, each in one commit; the deployed copy isn't touched", async () => {
    const repo = new FakeGitRepo(repoFiles());
    const deps = { fetch: repo.fetch, env };
    const create = planned(planCreateSitePage(root(), "s", { title: "New", slug: "new", addToNavigation: true }));
    assert.deepEqual(await applyContentChanges("sites", "s", create, "Create page s/new (hidden) from the admin", deps), { ok: true, live: "next-deploy" });
    assert.equal(repo.files[PAGE], "# New\n\n");
    assert.equal(repo.files[YAML], "# keep\ntitle: S\nvisibility: public\nnavigation:\n  - { title: Old, page: old }\n  - { title: New, page: new }\npages:\n  old: { language: ru }\n  new:\n    draft: true\n");
    assert.equal(repo.log.length, 1);
    assert.equal(fs.existsSync(local("pages/new.mdx")), false);

    // Before the next deploy, this server still has the old site.yaml: another change has to wait.
    const remove = planned(planDeleteSitePage(root(), "s", "old"));
    assert.deepEqual(await applyContentChanges("sites", "s", remove, "m", deps), { ok: false, error: CONTENT_CHANGED_MSG });
    assert.equal(repo.log.length, 1);

    const fresh = new FakeGitRepo(repoFiles());
    assert.equal((await applyContentChanges("sites", "s", remove, "Delete page s/old from the admin", { fetch: fresh.fetch, env })).ok, true);
    assert.deepEqual(Object.keys(fresh.files).sort(), [`${FOLDER}/pages/index.mdx`, YAML]);
    assert.equal(fresh.log.length, 1);
    assert.equal(fs.existsSync(local("pages/old.mdx")), true);
  });

  it("two changes before the deploy: the site in the repository still loads, whichever comes first", async () => {
    const files = { ...repoFiles(), [`${FOLDER}/pages/plain.mdx`]: "# Plain\n" };
    const deploy = (state: Record<string, string>) => {
      fs.rmSync(path.join(root(), "content"), { recursive: true, force: true });
      for (const [file, text] of Object.entries(state)) {
        const to = local(path.relative(FOLDER, file));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, text);
      }
    };
    // Each is planned from the deployed copy, which stays the same until the next deploy.
    const act = {
      create: (page: string) => planCreateSitePage(root(), "s", { title: "New", slug: page, addToNavigation: true }),
      delete: (page: string) => planDeleteSitePage(root(), "s", page),
      hide: (page: string) => planHideSitePage(root(), "s", page, true),
    };
    type Step = [keyof typeof act, string];
    // "plain" is not named in site.yaml, "old" is. `both`: neither change touches what the other
    // relies on (deleting "plain" leaves site.yaml as it is), so nothing has to wait.
    const pairs: { steps: [Step, Step]; both?: boolean }[] = [
      { steps: [["hide", "plain"], ["delete", "plain"]] },
      { steps: [["delete", "plain"], ["hide", "plain"]] },
      { steps: [["hide", "old"], ["delete", "old"]] },
      { steps: [["delete", "old"], ["hide", "old"]] },
      { steps: [["create", "new"], ["delete", "plain"]] },
      { steps: [["create", "new"], ["delete", "old"]] },
      { steps: [["delete", "old"], ["create", "new"]] },
      { steps: [["hide", "old"], ["delete", "plain"]] },
      { steps: [["delete", "plain"], ["create", "new"]], both: true },
      { steps: [["delete", "plain"], ["delete", "old"]], both: true },
    ];
    const waits = { ok: false, error: CONTENT_CHANGED_MSG };
    for (const { steps, both } of pairs) {
      const [first, second] = steps;
      for (const atOnce of [false, true]) {
        const name = `${first.join(" ")}, ${second.join(" ")}${atOnce ? ", at once" : ""}`;
        deploy(files);
        const repo = new FakeGitRepo(files);
        const run = ([what, page]: Step) => applyContentChanges("sites", "s", planned(act[what](page)), "m", { fetch: repo.fetch, env });
        const results = atOnce ? await Promise.all([run(first), run(second)]) : [await run(first), await run(second)];
        const refused = results.filter((r) => !r.ok);
        if (!atOnce) assert.deepEqual(results, [{ ok: true, live: "next-deploy" }, both ? { ok: true, live: "next-deploy" } : waits], name);
        // At once, either one may come first; two changes to the same page never both go through.
        else if (first[1] === second[1]) assert.deepEqual(refused, [waits], name);
        assert.equal(repo.log.length, 2 - refused.length, name);
        deploy(repo.files);
        assert.equal(loadSite("s").title, "S", name);
      }
    }

    // A page this server doesn't have yet can't be deleted or hidden, nor a deleted one made again.
    deploy(files);
    for (const what of ["delete", "hide"] as const) assert.deepEqual(act[what]("new"), { ok: false, error: "Page not found." });
    assert.match(JSON.stringify(act.create("plain")), /already exists/);
  });

  it("a page published minutes ago can be hidden at once; opening and deleting it wait for the deploy", async () => {
    const files = { ...repoFiles(), [`${FOLDER}/pages/plain.mdx`]: "# Plain\n" };
    fs.writeFileSync(local("pages/plain.mdx"), "# Plain\n");
    const waits = { ok: false, error: CONTENT_CHANGED_MSG };
    const done = { ok: true, live: "next-deploy" };
    const plans = {
      hide: (page: string) => planHideSitePage(root(), "s", page, true),
      open: (page: string) => planHideSitePage(root(), "s", page, false),
      delete: (page: string) => planDeleteSitePage(root(), "s", page),
    };
    // "old" is named in site.yaml, "plain" isn't.
    for (const page of ["old", "plain"]) {
      const file = `${FOLDER}/pages/${page}.mdx`;
      const published = () => {
        const repo = new FakeGitRepo(files);
        repo.push({ [file]: "# Published minutes ago\n" });
        const run = (what: keyof typeof plans) => applyContentChanges("sites", "s", planned(plans[what](page)), "m", { fetch: repo.fetch, env });
        return { repo, run };
      };
      const { repo, run } = published();
      assert.deepEqual(await run("hide"), done, page);
      assert.equal(repo.files[file], "# Published minutes ago\n");
      assert.match(repo.files[YAML]!, /draft: true/);
      // A double click is still one commit; a delete still finds that both files changed.
      assert.deepEqual(await run("hide"), done);
      assert.deepEqual(await run("delete"), waits);
      assert.equal(repo.log.length, 2);

      const other = published();
      assert.deepEqual(await other.run("delete"), waits);
      assert.deepEqual(other.repo.log, ["someone else"]);

      // Both at once, whichever comes first: never a site.yaml that names a missing page.
      const both = published();
      await Promise.all([both.run("hide"), both.run("delete")]);
      assert.equal(both.repo.files[file], "# Published minutes ago\n");

      // Gone from the repository since the build: there is nothing to hide.
      const gone = new FakeGitRepo(files);
      gone.push({ [file]: undefined });
      assert.deepEqual(await applyContentChanges("sites", "s", planned(plans.hide(page)), "m", { fetch: gone.fetch, env }), waits);
      assert.deepEqual(gone.log, ["someone else"]);
    }

    // The page is hidden here and got a new text since: opening it would show a text nobody checked.
    fs.writeFileSync(local("site.yaml"), SITE_YAML.replace("{ language: ru }", "{ draft: true }"));
    const hidden = new FakeGitRepo({ ...files, [YAML]: fs.readFileSync(local("site.yaml"), "utf8") });
    hidden.push({ [OLD]: "# Published minutes ago\n" });
    assert.deepEqual(await applyContentChanges("sites", "s", planned(plans.open("old")), "m", { fetch: hidden.fetch, env }), waits);
    assert.deepEqual(hidden.log, ["someone else"]);
  });

  it("GitHub's failure is told without its details", async (t) => {
    t.mock.method(console, "error", quiet);
    const repo = new FakeGitRepo(repoFiles());
    repo.before = () => new Response("secret details", { status: 401 });
    const changes = planned(planDeleteSitePage(root(), "s", "old"));
    assert.deepEqual(await applyContentChanges("sites", "s", changes, "m", { fetch: repo.fetch, env }), { ok: false, error: CONTENT_COMMIT_FAILED_MSG });
  });

  it("a 422 gives the same branch-settings hint as publishing a draft, without response details", async (t) => {
    t.mock.method(console, "error", quiet);
    const changes = planned(planDeleteSitePage(root(), "s", "old"));
    for (const step of ["/git/trees", "/git/commits", "/git/refs/heads/main"]) {
      const repo = new FakeGitRepo(repoFiles());
      const head = repo.head;
      repo.before = (_method, p) => p === step ? new Response("secret details", { status: 422 }) : undefined;
      assert.deepEqual(await applyContentChanges("sites", "s", changes, "m", { fetch: repo.fetch, env }), {
        ok: false, error: `${CONTENT_COMMIT_FAILED_MSG} ${GIT_SETTINGS_HINT}`,
      });
      assert.equal(repo.head, head);
      assert.deepEqual(repo.log, []);
    }
  });

  it("without the token, or without publish: on Vercel, it says why and does nothing", async () => {
    assert.match(contentChangesBlockedReason("sites", "s", { env: {} }) ?? "", /token is missing/);
    assert.match(contentChangesBlockedReason("sites", "t", { env }) ?? "", /not supported in this deployment/);
    assert.equal(contentChangesBlockedReason("sites", "s", { env }), null);
    assert.match(contentChangesBlockedReason("sites", "../s", { env }) ?? "", /Not found/);
    delete process.env.VERCEL;
    assert.equal(contentChangesBlockedReason("sites", "t", { env }), null);
    // A source that publishes to GitHub never falls back to writing this server's copy.
    assert.match(contentChangesBlockedReason("sites", "s", { env: {} }) ?? "", /token is missing/);
  });

  it("refuses any other file of the site, and links", async () => {
    const repo = new FakeGitRepo(repoFiles());
    for (const file of ["../../../config/admins.yaml", "pages/../site.yaml", "assets/x.mdx", "pages/A.mdx", "pages/new.yaml", "pages/a/b.mdx", "offering.yaml", "/etc/x.mdx"]) {
      const r = await applyContentChanges("sites", "s", [{ path: file, before: null, after: "x" }], "m", { fetch: repo.fetch, env });
      assert.equal(r.ok, false, file);
    }
    fs.symlinkSync(local("pages/index.mdx"), local("pages/link.mdx"));
    const r = await applyContentChanges("sites", "s", [{ path: "pages/link.mdx", before: "# Home\n", after: null }], "m", { fetch: repo.fetch, env });
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.error, /link to another file/);
    assert.deepEqual(repo.calls, []);
  });
});
