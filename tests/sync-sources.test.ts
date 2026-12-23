import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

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
    };
  }
  const strictBuild = () =>
    run({
      SOURCES_STRICT: "1",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${path.join(project, "github")}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
    });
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

  it("strict: a missing dir: source still stops the build", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - dir: nowhere\n");
    const r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /stopping the build/);
  });
});
