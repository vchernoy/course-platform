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

  it("strict: a missing dir: source still stops the build", () => {
    fs.writeFileSync(path.join(project, "config/sources.yaml"), "customers:\n  - id: me\n    sources:\n      - dir: nowhere\n");
    const r = run({ SOURCES_STRICT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /stopping the build/);
  });
});
