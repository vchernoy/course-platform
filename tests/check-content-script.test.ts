import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * scripts/check-content.ts exit codes: errors fail `npm run check:content` (CI, content pull
 * requests), but never the build's report-only run (a content typo must not hold up a deploy that
 * makes paid enrollments go live). The checks themselves: tests/content-check.spec.ts.
 */
const repoRoot = process.cwd();
const tsx = path.join(repoRoot, "node_modules", ".bin", "tsx");
const script = path.join(repoRoot, "scripts", "check-content.ts");

let project: string;

function run(...args: string[]) {
  return spawnSync(tsx, ["--tsconfig", path.join(repoRoot, "tsconfig.json"), "--conditions=import", script, ...args], {
    cwd: project,
    encoding: "utf8",
  });
}

const put = (rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
  fs.writeFileSync(path.join(project, rel), body);
};

before(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "check-content-")));
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
  put("repo/content/offerings/course/offering.yaml", "title: Course\nformat: course\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: a\n        title: A\n");
  put("repo/content/offerings/course/m/a.mdx", "Broken <Callout>\n");
});

after(() => fs.rmSync(project, { recursive: true, force: true }));

describe("scripts/check-content.ts", () => {
  it("fails on errors, naming the file", () => {
    const r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /\[content-check\] ERROR acme\/course\/m\/a\.mdx: MDX does not compile/);
    assert.match(r.stdout, /1 offering\(s\), 1 lesson\(s\), 0 site\(s\), 0 page\(s\), 0 calculator block\(s\), 0 self-test\(s\): 1 error\(s\), 0 warning\(s\)/);
  });

  it("--report-only (the build) prints the same problems and exits 0", () => {
    const r = run("--report-only");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /ERROR acme\/course\/m\/a\.mdx/);
    assert.match(r.stdout, /\[content-check\] 1 problem\(s\); the build continues/);
  });

  it("a folder source that isn't there, or no content at all, fails instead of a false green", () => {
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n        path: wrong\n");
    let r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /ERROR folder source\(s\) not found: acme\/repo/);
    assert.match(r.stderr, /ERROR no offerings or sites found/);
    // The build's report-only run still never fails.
    assert.equal(run("--report-only").status, 0);

    fs.mkdirSync(path.join(project, "empty"), { recursive: true });
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: empty\n");
    r = run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /folder source/);
    assert.match(r.stderr, /ERROR no offerings or sites found/);
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
  });

  it("--report-only exits 0 even when the check cannot run", () => {
    put("config/sources.yaml", "customers: [oops\n");
    const r = run("--report-only");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /\[content-check\] the check itself failed: /);
    assert.match(r.stdout, /content was not checked; the build continues/);
    assert.notEqual(run().status, 0);
  });
});
