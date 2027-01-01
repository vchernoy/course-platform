import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { sourcesFingerprint } from "../lib/source-fingerprint";

const repoRoot = process.cwd();
const tsx = path.join(repoRoot, "node_modules", ".bin", "tsx");
const script = path.join(repoRoot, "scripts", "sync-sources.ts");

let project: string;

function run(env: Record<string, string | undefined> = {}) {
  const clean = { ...process.env };
  for (const k of ["VERCEL", "SOURCES_STRICT", "TEST_SYNC_TOKEN"]) delete clean[k];
  // The script imports lib/ modules that use the @/ alias; the temp project has no tsconfig.
  return spawnSync(tsx, ["--tsconfig", path.join(repoRoot, "tsconfig.json"), script], {
    cwd: project,
    encoding: "utf8",
    env: { ...clean, NODE_ENV: "production", ...env },
  });
}

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "sync-sources-"));
  fs.mkdirSync(path.join(project, "config"));
  // A private source whose token variable is not set: no network is needed to hit the error.
  fs.writeFileSync(
    path.join(project, "config/sources.yaml"),
    "customers:\n  - id: me\n    sources:\n      - repo: example/private-content\n        tokenEnv: TEST_SYNC_TOKEN\n"
  );
});

afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

describe("scripts/sync-sources.ts", () => {
  it("skips an unusable source when not strict", () => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /skipping me\/example-private-content: environment variable TEST_SYNC_TOKEN/);
  });

  it("fails when SOURCES_STRICT is set in the environment", () => {
    const r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /stopping the build/);
  });

  it("reads SOURCES_STRICT from .env.local, like next build", () => {
    fs.writeFileSync(path.join(project, ".env.local"), "SOURCES_STRICT=1\n");
    const r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /stopping the build/);
  });

  it("reads SOURCES_STRICT from .env.production for self-hosted builds", () => {
    fs.writeFileSync(path.join(project, ".env.production"), "SOURCES_STRICT=1\n");
    const r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
  });

  it("stops the build when a customer's admins.yaml has a mistake, and passes once it is fixed", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - dir: users\n");
    fs.mkdirSync(path.join(project, "users/config"), { recursive: true });
    const admins = path.join(project, "users/config/admins.yaml");
    fs.writeFileSync(admins, "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: offering }\n");
    let r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /me admins\.yaml: .*scope\.slug is required when type is offering/);
    assert.match(r.stderr, /stopping the build/);
    fs.writeFileSync(admins, "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: platform }\n");
    r = run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /config files checked/);
  });

  it("strict: a customer whose source fails is frozen at their last good copy, and everyone else deploys", () => {
    fs.writeFileSync(
      path.join(project, "config/sources.yaml"),
      "customers:\n  - id: me\n    sources:\n      - repo: example/private-content\n        tokenEnv: TEST_SYNC_TOKEN\n  - id: other\n    sources:\n      - dir: other\n"
    );
    fs.mkdirSync(path.join(project, "other/config"), { recursive: true });
    fs.writeFileSync(path.join(project, "other/config/admins.yaml"), "admins:\n  - email: o@example.com\n    assignments:\n      - role: owner\n        scope: { type: platform }\n");
    // No good copy yet: the build stops, as before.
    let r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /no good copy .* stopping the build/);
    // A good copy from an earlier build.
    const good = path.join(project, ".next/cache/content-sources-good/me");
    fs.mkdirSync(path.join(good, "example-private-content/config"), { recursive: true });
    fs.writeFileSync(path.join(good, "example-private-content/config/students.yaml"), "students:\n  - email: kept@example.com\n    offerings: [c]\n");
    fs.writeFileSync(path.join(good, ".snapshot.json"), JSON.stringify({ savedAt: "2027-01-01T00:00:00.000Z", commits: ["example/private-content@HEAD=abc"] }));
    r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /me: 1 source\(s\) failed; this customer keeps the sources of 2027-01-01T00:00:00.000Z/);
    assert.match(r.stdout, /Frozen at their last good sources: me\./);
    assert.ok(fs.existsSync(path.join(project, "external-content/me/example-private-content/config/students.yaml")));
    assert.ok(!fs.existsSync(path.join(project, "external-content/me/.snapshot.json")));
    // A good copy laid out for another source id (sources.yaml changed since) can't stand in.
    fs.renameSync(path.join(good, "example-private-content"), path.join(good, "old-id"));
    r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /last good copy has no example-private-content/);
    fs.renameSync(path.join(good, "old-id"), path.join(good, "example-private-content"));
    r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    // The fingerprint still says "missing", so the scheduled check keeps retrying.
    const info = JSON.parse(fs.readFileSync(path.join(project, "public/build-info.json"), "utf8"));
    assert.match(info.sources, /^[0-9a-f]{64}$/);
  });

  /** A local git repository that stands in for github.com/<name>, and what a strict build says with it. */
  function localRepo(name: string) {
    const dir = path.join(project, "github", `${name}.git`);
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    fs.mkdirSync(dir, { recursive: true });
    git("init", "--quiet");
    return {
      branch: (name: string) => git("checkout", "-b", name),
      /** Commits these files; null deletes a file or folder. */
      commit(files: Record<string, string | null>) {
        for (const [rel, body] of Object.entries(files)) {
          const file = path.join(dir, rel);
          if (body === null) fs.rmSync(file, { recursive: true });
          else {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, body);
          }
        }
        git("add", "-A");
        git("commit", "--quiet", "-m", "edit");
      },
      /** Commits a symbolic link. */
      link(rel: string, to: string) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.symlinkSync(to, path.join(dir, rel));
        git("add", "-A");
        git("commit", "--quiet", "-m", "link");
      },
      head: () => spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim(),
    };
  }
  const build = (env: Record<string, string> = {}) =>
    run({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${path.join(project, "github")}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      ...env,
    });
  const strictBuild = () => build({ SOURCES_STRICT: "1" });
  const enrolled = (...names: string[]) => `students:\n${names.map((n) => `  - email: ${n}@example.com\n    offerings: [c]\n`).join("")}`;
  const SITE = "title: Shop\nvisibility: public\nnavigation: []\n";
  const course = (salesPage: string) => `title: C\nformat: course\nmodules:\n  - slug: m1\n    title: M1\n    lessons:\n      - slug: l1\n        title: L1\nsalesPage: ${salesPage}\n`;
  const liveStudents = () => fs.readFileSync(path.join(project, "external-content/me/me-content/config/students.yaml"), "utf8");

  it("strict: a course's sales page that is gone or broken doesn't keep a new enrollment from going live", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - repo: me/content\n");
    const repo = localRepo("me/content");
    const start = {
      "config/students.yaml": enrolled("first"),
      "content/offerings/c/offering.yaml": course("{ site: shop, page: buy }"),
      "content/sites/shop/site.yaml": SITE,
      "content/sites/shop/pages/index.mdx": "# Shop\n",
      "content/sites/shop/pages/buy.mdx": "# Buy\n",
    };
    repo.commit(start);
    let r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, "");
    for (const [i, [edit, why]] of (
      [
        [{ "content/sites/shop/pages/buy.mdx": null }, /site shop has no page buy/],
        [{ "content/sites/shop/site.yaml": "title: 7\n" }, /site shop can't be loaded/],
        [{ "content/sites/shop": null }, /site shop not found/],
      ] as const
    ).entries()) {
      repo.commit({ ...start, ...edit, "config/students.yaml": enrolled("first", `new${i}`) });
      r = strictBuild();
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(liveStudents(), new RegExp(`new${i}@`), "the new enrollment is live");
      assert.doesNotMatch(r.stdout + r.stderr, /Frozen|keeps the sources/);
      assert.match(r.stderr, why);
      assert.match(r.stderr, /ERROR me offering\.yaml: c: salesPage: .*the build continues/);
      assert.match(r.stderr, /\[alert\] .*A course's sales page is missing \| customers: me /, "the owner is told");
    }
    // Without a good copy from an earlier build, too.
    fs.rmSync(path.join(project, ".next"), { recursive: true });
    r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(liveStudents(), /new2@/);
  });

  it("strict: a course or site with a mistake in its file stops nothing, and the owner is told which and why", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - repo: me/content\n");
    const repo = localRepo("me/content");
    const good = { "config/students.yaml": enrolled("first"), "content/offerings/c/offering.yaml": course("{ site: shop }"), "content/sites/shop/site.yaml": SITE, "content/sites/shop/pages/index.mdx": "# Shop\n" };
    repo.commit(good);
    let r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, "");
    const typo = { "content/offerings/c/offering.yaml": `drafts: true\n${good["content/offerings/c/offering.yaml"]}` };
    repo.commit({ ...typo, "config/students.yaml": enrolled("first", "new") });
    r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(liveStudents(), /new@/, "the new enrollment is live");
    assert.doesNotMatch(r.stdout + r.stderr, /Frozen|keeps the sources/);
    const told = /\[alert\] .*A course or site can't be opened \| how many: 1 \| first: me\/c: offering\.yaml: drafts is not a course setting \(did you mean draft\?\) /;
    assert.match(r.stderr, told);
    // A customer frozen at a copy that has the key: a build before this check could have kept it.
    repo.commit({ ...good, "config/admins.yaml": "admins: 1\n" });
    r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Frozen at their last good sources: me\./);
    assert.match(r.stderr, told);
    // Not strict (a laptop, CI): no alert, though the same course is refused.
    repo.commit({ ...typo, "config/admins.yaml": null });
    r = build();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(project, "external-content/me/me-content/content/offerings/c/offering.yaml"), "utf8"), /^drafts: true/, "the sync ran");
    assert.doesNotMatch(r.stderr, /\[alert\]/);
  });

  it("strict: a sales page on another customer's site still freezes the customer", () => {
    fs.writeFileSync(
      path.join(project, "config/sources.yaml"),
      "customers:\n  - id: me\n    sources:\n      - repo: me/content\n  - id: other\n    sources:\n      - repo: other/content\n"
    );
    localRepo("other/content").commit({ "content/sites/theirs/site.yaml": SITE, "content/sites/theirs/pages/index.mdx": "# Theirs\n" });
    const repo = localRepo("me/content");
    repo.commit({
      "config/students.yaml": enrolled("first"),
      "content/offerings/c/offering.yaml": course("{ site: shop }"),
      "content/sites/shop/site.yaml": SITE,
      "content/sites/shop/pages/index.mdx": "# Shop\n",
    });
    let r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    repo.commit({ "config/students.yaml": enrolled("first", "second"), "content/offerings/c/offering.yaml": course("{ site: theirs }") });
    r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Frozen at their last good sources: me\./);
    assert.doesNotMatch(liveStudents(), /second@/);
  });

  /** Customers with one GitHub source each (`<id>/content`), in this order in sources.yaml, plus extra source lines. */
  function customers(ids: string[], extra: Record<string, string> = {}) {
    const entry = (id: string) => `  - id: ${id}\n    sources:\n      - repo: ${id}/content\n${extra[id] ?? ""}`;
    fs.writeFileSync(path.join(project, "config/sources.yaml"), `customers:\n${ids.map(entry).join("")}`);
  }
  const site = (slug: string, title: string) => ({
    [`content/sites/${slug}/site.yaml`]: `title: ${title}\nvisibility: public\nnavigation: []\n`,
    [`content/sites/${slug}/pages/index.mdx`]: `# ${title}\n`,
  });
  const live = (customer: string, rel: string) => path.join(project, "external-content", customer, `${customer}-content`, rel);
  const has = (customer: string, rel: string) => fs.existsSync(live(customer, rel));
  const goodCopy = (customer: string) => path.join(project, ".next/cache/content-sources-good", customer);
  const passes = () => {
    const r = strictBuild();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r;
  };
  const stops = (why: RegExp) => {
    const r = strictBuild();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, why);
    assert.match(r.stderr, /stopping the build/);
    return r;
  };
  const UNCLEAR = /Duplicate (sites|offerings) slug "\w+" .* It isn't clear which customer had the name first/;

  // Never by the order in sources.yaml: the newcomer is listed after the owner, then before.
  for (const order of [["owner", "late"], ["late", "owner"]]) {
    it(`strict: a customer who takes another's site or course name is frozen, and the owner keeps it (${order.join(", ")})`, () => {
      customers(order);
      const owner = localRepo("owner/content");
      const late = localRepo("late/content");
      owner.commit({ "config/students.yaml": enrolled("own"), "content/offerings/c/offering.yaml": course("{ site: shop }"), ...site("shop", "Owner") });
      late.commit({ "config/students.yaml": enrolled("first"), ...site("blog", "Late") });
      passes();
      owner.commit({ "config/students.yaml": enrolled("own", "new") });
      for (const taken of [site("shop", "Taken"), { "content/offerings/c/offering.yaml": course("{ site: blog }") }]) {
        late.commit({ "config/students.yaml": enrolled("first", "second"), ...taken });
        const r = passes();
        assert.match(r.stderr, /Duplicate (sites|offerings) slug .* owner had it in the last good build and keeps it/);
        assert.match(r.stderr, /ERROR late: a course or site name is another customer's; this customer keeps the sources of/);
        assert.match(r.stdout, /Frozen at their last good sources: late\./);
        assert.match(r.stderr, /\[alert\] .*frozen at the last good build \| customers: late /);
        // The owner deploys as usual, new students included; the other one is back at its copy, whole.
        assert.match(fs.readFileSync(live("owner", "config/students.yaml"), "utf8"), /new@/);
        assert.match(fs.readFileSync(live("owner", "content/sites/shop/site.yaml"), "utf8"), /title: Owner/);
        assert.doesNotMatch(fs.readFileSync(live("late", "config/students.yaml"), "utf8"), /second@/);
        assert.deepEqual([has("late", "content/sites/blog"), has("late", "content/sites/shop"), has("late", "content/offerings/c")], [true, false, false]);
        late.commit(Object.fromEntries(Object.keys(taken).map((f) => [f, null])));
      }
      // Renamed: everything of theirs goes live.
      late.commit(site("shop2", "Late"));
      assert.equal(passes().stderr, "");
      assert.match(fs.readFileSync(live("late", "config/students.yaml"), "utf8"), /second@/);
    });

    it(`strict: a new customer who takes a name is left out, and in once it is renamed (${order.join(", ")})`, () => {
      customers(["owner"]);
      localRepo("owner/content").commit({ "config/students.yaml": enrolled("own"), ...site("shop", "Owner") });
      passes();
      customers(order);
      const late = localRepo("late/content");
      late.commit({ "config/students.yaml": enrolled("first"), ...site("shop", "Late"), ...site("blog", "Late") });
      for (let i = 0; i < 2; i++) {
        const r = passes();
        assert.match(r.stdout, /Left out: late\./);
        assert.match(r.stderr, /\[alert\] .*A new customer is left out of the site \| customers: late /);
        assert.ok(!fs.existsSync(path.join(project, "external-content/late")), "nothing of theirs is in the build");
        assert.ok(!fs.existsSync(goodCopy("late")), "and it is no good copy");
        assert.match(fs.readFileSync(live("owner", "content/sites/shop/site.yaml"), "utf8"), /title: Owner/);
      }
      late.commit({ "content/sites/shop": null });
      assert.equal(passes().stderr, "");
      assert.ok(has("late", "content/sites/blog/site.yaml"));
    });

    it(`strict: a name that is new to both customers stops the build, every time (${order.join(", ")})`, () => {
      customers(order);
      const a = localRepo("owner/content");
      const b = localRepo("late/content");
      // Without any good copy, then with copies that don't have the name.
      a.commit({ "config/students.yaml": enrolled("a"), ...site("shop", "A") });
      b.commit({ "config/students.yaml": enrolled("b"), ...site("shop", "B") });
      for (let i = 0; i < 2; i++) stops(UNCLEAR);
      assert.ok(!fs.existsSync(goodCopy("owner")) && !fs.existsSync(goodCopy("late")), "a stopped build makes nobody the owner");
      a.commit({ "content/sites/shop": null });
      b.commit({ "content/sites/shop": null });
      passes();
      a.commit({ "content/offerings/c/offering.yaml": course("{ site: x }") });
      b.commit({ "content/offerings/c/offering.yaml": course("{ site: x }") });
      for (let i = 0; i < 2; i++) stops(UNCLEAR);
    });
  }

  it("strict: a name that both good copies have stops the build", () => {
    customers(["a", "b"]);
    localRepo("a/content").commit({ ...site("shop", "A") });
    localRepo("b/content").commit({ ...site("blog", "B") });
    passes();
    localRepo("b/content").commit({ ...site("shop", "B") });
    fs.cpSync(path.join(goodCopy("a"), "a-content/content/sites/shop"), path.join(goodCopy("b"), "b-content/content/sites/shop"), { recursive: true });
    stops(UNCLEAR);
  });

  it("strict: a good copy that brings a name back keeps it for its customer", () => {
    customers(["b", "a"]);
    const a = localRepo("a/content");
    const b = localRepo("b/content");
    a.commit({ "config/students.yaml": enrolled("a"), ...site("shop", "A") });
    b.commit({ "config/students.yaml": enrolled("b"), ...site("blog", "B") });
    passes();
    // a gives the name up, but in a commit that can't deploy; b takes it in the same build.
    a.commit({ "config/students.yaml": "students: 7\n", "content/sites/shop": null });
    b.commit({ ...site("shop", "B") });
    const r = passes();
    assert.match(r.stdout, /Frozen at their last good sources: b, a\./);
    assert.match(fs.readFileSync(live("a", "content/sites/shop/site.yaml"), "utf8"), /title: A/);
    assert.ok(!has("b", "content/sites/shop"));
    // Once a's change can deploy, the name is free.
    a.commit({ "config/students.yaml": enrolled("a") });
    assert.equal(passes().stderr, "");
    assert.ok(has("b", "content/sites/shop") && !has("a", "content/sites/shop"));
  });

  const put = (files: Record<string, string>, base: string) => {
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(project, base, rel)), { recursive: true });
      fs.writeFileSync(path.join(project, base, rel), body);
    }
  };

  // This repository's own content/ (`self`) and `dir:` sources have no copy, only a list of names.
  for (const [kind, line, base] of [["this repository", "      - self: true\n", "."], ["a folder", "      - dir: folder\n", "folder"]] as const) {
    it(`strict: a name in ${kind} stays its owner's, and another customer who takes it doesn't stop the build`, () => {
      customers(["a", "b"], { a: line });
      put(site("shop", "Platform"), base);
      localRepo("a/content").commit(site("a", "A"));
      const b = localRepo("b/content");
      b.commit({ "config/students.yaml": enrolled("first"), ...site("b", "B") });
      passes();
      b.commit({ "config/students.yaml": enrolled("first", "second"), ...site("shop", "B") });
      let r = passes();
      assert.match(r.stderr, /a had it in the last good build and keeps it/);
      assert.match(r.stdout, /Frozen at their last good sources: b\./);
      assert.ok(!has("b", "content/sites/shop"));
      // A customer no build has had is left out instead.
      customers(["a", "b", "late"], { a: line });
      localRepo("late/content").commit(site("shop", "Late"));
      r = passes();
      assert.match(r.stdout, /Left out: late\./);
      // Without the list (a build without cache), nothing tells who had it: the build stops.
      fs.rmSync(path.join(project, ".next"), { recursive: true });
      stops(UNCLEAR);
    });
  }

  it("strict: a folder source that takes a GitHub customer's name stops the build", () => {
    customers(["a", "b"], { a: "      - dir: folder\n" });
    fs.mkdirSync(path.join(project, "folder"));
    localRepo("a/content").commit(site("a", "A"));
    localRepo("b/content").commit(site("shop", "B"));
    passes();
    // Freezing a's GitHub source doesn't take the name back.
    put(site("shop", "A"), "folder");
    stops(/Duplicate sites slug "shop"/);
  });

  it("strict: a new customer who shares a repository with a listed one is still new, and is left out", () => {
    customers(["owner"]);
    localRepo("owner/content").commit(site("shop", "Owner"));
    passes();
    // An entry copied from another one, with repo: not changed yet.
    fs.writeFileSync(
      path.join(project, "config/sources.yaml"),
      "customers:\n  - id: owner\n    sources:\n      - repo: owner/content\n  - id: late\n    sources:\n      - repo: owner/content\n"
    );
    assert.match(passes().stdout, /Left out: late\./);
  });

  it("strict: a customer whose id was renamed isn't left out as a new one; the build stops", () => {
    customers(["owner", "old"]);
    localRepo("owner/content").commit(site("shop", "Owner"));
    const repo = localRepo("old/content");
    repo.commit({ "config/students.yaml": enrolled("first"), ...site("blog", "Old") });
    passes();
    fs.writeFileSync(
      path.join(project, "config/sources.yaml"),
      "customers:\n  - id: owner\n    sources:\n      - repo: owner/content\n  - id: renamed\n    sources:\n      - repo: Old/Content\n        id: old-content\n"
    );
    // The repository's address stays; only the capitals differ, as GitHub allows.
    fs.mkdirSync(path.join(project, "github/Old"), { recursive: true });
    fs.symlinkSync(path.join(project, "github/old/content.git"), path.join(project, "github/Old/Content.git"));
    repo.commit(site("shop", "Old"));
    const r = stops(/no good copy/);
    assert.doesNotMatch(r.stdout, /Left out/);
    assert.match(r.stderr, /renamed: not a new customer/);
    assert.doesNotMatch(r.stderr, /It isn't clear/);
  });

  it("strict: renaming a customer on another branch of the same repository stops a name clash instead of leaving them out", () => {
    const repo = localRepo("shared/content");
    repo.branch("owner");
    repo.commit(site("shop", "Owner"));
    repo.branch("old");
    repo.commit({ "content/sites/shop": null, ...site("blog", "Old") });
    const sources = (id: string, ref: string) => fs.writeFileSync(
      path.join(project, "config/sources.yaml"),
      `customers:\n  - id: owner\n    sources:\n      - repo: shared/content\n        ref: owner\n  - id: ${id}\n    sources:\n      - repo: shared/content\n        ref: ${ref}\n`
    );
    sources("old", "old");
    passes();

    // The second customer is renamed and takes the owner's site slug. The old snapshot
    // belongs to the unlisted old customer on this branch, not the listed owner.
    sources("renamed", "old");
    repo.commit({ "content/sites/blog": null, ...site("shop", "Old") });
    const r = stops(/no good copy/);
    assert.doesNotMatch(r.stdout, /Left out/);
    assert.match(r.stderr, /renamed: not a new customer/);

    // A separate branch with no prior snapshot really is a new customer.
    repo.branch("late");
    sources("late", "late");
    assert.match(passes().stdout, /Left out: late\./);
    assert.equal(fs.readFileSync(path.join(project, "external-content/owner/shared-content/content/sites/shop/pages/index.mdx"), "utf8"), "# Owner\n");
    assert.ok(!fs.existsSync(path.join(project, "external-content/late")));
  });

  it("strict: a customer who moved from a folder to GitHub isn't left out as a new one", () => {
    customers(["owner"]);
    localRepo("owner/content").commit(site("shop", "Owner"));
    const moved = localRepo("moved/content");
    moved.commit(site("shop", "Moved"));
    const owner = "  - id: owner\n    sources:\n      - repo: owner/content\n";
    const sources = (entry: string) => fs.writeFileSync(path.join(project, "config/sources.yaml"), `customers:\n${owner}  - id: moved\n    sources:\n      - ${entry}\n`);
    put({ "config/students.yaml": enrolled("first") }, "folder");
    sources("dir: folder");
    passes();
    sources("repo: moved/content");
    const r = stops(/Duplicate sites slug "shop"/);
    assert.doesNotMatch(r.stdout, /Left out/);
  });

  it("strict: one name twice in a customer's own sources is that customer's problem only", () => {
    customers(["me", "other"], { me: "      - repo: me/more\n" });
    const other = localRepo("other/content");
    other.commit({ "config/students.yaml": enrolled("o"), "content/offerings/x/offering.yaml": course("{ site: y }"), ...site("y", "Y") });
    localRepo("me/content").commit({ "config/students.yaml": enrolled("first"), "content/offerings/c/offering.yaml": course("{ site: shop }"), ...site("shop", "Me") });
    const more = localRepo("me/more");
    more.commit({ "content/sites/more/site.yaml": SITE, "content/offerings/c/offering.yaml": course("{ site: shop }") });
    stops(/Duplicate offerings slug "c" in sources me\/me-content and me\/me-more/);
    more.commit({ "content/offerings/c": null });
    passes();
    more.commit({ "content/offerings/c/offering.yaml": course("{ site: shop }") });
    other.commit({ "config/students.yaml": enrolled("o", "new") });
    const r = passes();
    assert.match(r.stderr, /ERROR me: a course or site name is there twice; this customer keeps the sources of/);
    assert.match(r.stdout, /Frozen at their last good sources: me\./);
    assert.match(fs.readFileSync(live("other", "config/students.yaml"), "utf8"), /new@/);
    assert.ok(!fs.existsSync(path.join(project, "external-content/me/me-more/content/offerings/c")));
  });

  it("strict: symlinks outside config/ and content/ are ignored, and what they point to stays", () => {
    customers(["me", "other"]);
    const secret = path.join(project, "outside");
    fs.mkdirSync(secret);
    fs.writeFileSync(path.join(secret, "keep.txt"), "x");
    localRepo("other/content").commit({ "config/students.yaml": enrolled("o") });
    const repo = localRepo("me/content");
    repo.commit({ "config/students.yaml": enrolled("first") });
    repo.link("NOTES", "config/students.yaml");
    repo.link("docs/folder", secret);
    repo.link("docs/content", "../../../other/other-content/config");
    const r = passes(); // no good copy needed
    assert.equal(r.stderr, "");
    assert.match(r.stdout, /me\/me-content: ignored symlinks outside config\/ and content\/: NOTES, docs\/content, docs\/folder/);
    assert.deepEqual(fs.readdirSync(path.join(project, "external-content/me/me-content")), ["config"]);
    assert.ok(fs.existsSync(path.join(secret, "keep.txt")) && has("other", "config/students.yaml"));
  });

  it("strict: a symlink inside config/ or content/, or in place of them, freezes only that customer", () => {
    customers(["me", "other"]);
    const start = { "config/students.yaml": enrolled("first"), ...site("shop", "Me") };
    const other = localRepo("other/content");
    const cases: [string, string, string | null][] = [
      ["config/admins.yaml", "../../../other/other-content/config/admins.yaml", null],
      ["content/sites/shop/pages/more.mdx", "index.mdx", null],
      ["content/sites/linked", "shop", null],
      ["config", "../../other/other-content/config", "config"],
      ["content", "real", "content"],
    ];
    const repo = localRepo("me/content");
    repo.commit(start);
    other.commit({ "config/students.yaml": enrolled("o") });
    passes();
    for (const [i, [at, to, gone]] of cases.entries()) {
      if (gone) repo.commit({ [gone]: null });
      repo.commit({ [`real/sites/r${i}/site.yaml`]: SITE });
      repo.link(at, to);
      other.commit({ "config/students.yaml": enrolled("o", `new${i}`) });
      const r = passes();
      assert.match(r.stderr, new RegExp(`ERROR me/me-content: config/ or content/ contains symlinks, .*: ${at}$`, "m"));
      assert.match(r.stdout, /Frozen at their last good sources: me\./);
      assert.match(fs.readFileSync(live("other", "config/students.yaml"), "utf8"), new RegExp(`new${i}@`));
      assert.match(liveStudents(), /first@/);
      assert.ok(!fs.lstatSync(live("me", "config")).isSymbolicLink() && has("me", "content/sites/shop/pages/index.mdx"));
      // The commit is known, so the scheduled check waits for the fix instead of deploying it again.
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(project, "public/build-info.json"), "utf8")).sources,
        sourcesFingerprint([{ repo: "me/content", sha: repo.head() }, { repo: "other/content", sha: other.head() }])
      );
      repo.commit({ [at]: null, ...start });
    }
    // Without a good copy the build stops, as for a source that can't be fetched.
    repo.link("config/admins.yaml", "students.yaml");
    fs.rmSync(path.join(project, ".next"), { recursive: true });
    stops(/contains symlinks/);
    // Not strict: skipped, and nothing of it is left behind.
    const r = run({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${path.join(project, "github")}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /skipping me\/me-content: .*contains symlinks/);
    assert.ok(!fs.existsSync(path.join(project, "external-content/me/me-content")));
  });

  it("strict: a symlink on the way to the source's path: is not followed", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - repo: me/content\n        path: classes/2027\n");
    const repo = localRepo("me/content");
    repo.commit({ "classes/2027/config/students.yaml": enrolled("first"), "README.md": "x" });
    repo.link("classes/2026", "2027");
    repo.link("content", "classes");
    assert.equal(passes().stderr, "", "links beside the path are ignored");
    repo.commit({ classes: null, "real/2027/config/students.yaml": enrolled("second") });
    repo.link("classes", "real");
    const r = passes();
    assert.match(r.stderr, /classes\/2027 does not exist/);
    assert.match(r.stdout, /Frozen at their last good sources: me\./);
    assert.match(fs.readFileSync(live("me", "classes/2027/config/students.yaml"), "utf8"), /first@/);
  });

  it("strict: a missing dir: source still stops the build", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - dir: nowhere\n");
    const r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /stopping the build/);
  });
});
