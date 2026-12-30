import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import yaml from "yaml";
import { validateAdminsContent } from "../lib/admins";

const root = path.resolve(import.meta.dirname, "..");
const files = fs.readdirSync(path.join(root, "config"), { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));

// This repository is public: real people belong in a private source (docs/content-sources.md).
// A fork's CI skips this: a private fork may keep its own people here.
const skip = (process.env.GITHUB_REPOSITORY ?? "vchernoy/course-platform") !== "vchernoy/course-platform";

test("config/ holds only example.com addresses", { skip }, () => {
  assert.ok(files.length >= 3);
  for (const file of files) {
    // The address itself stays out of the message: CI logs are public too.
    const real = [...fs.readFileSync(file, "utf8").matchAll(/[\p{L}\p{N}._%+-]+@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/gu)]
      .filter((m) => m[1]!.toLowerCase() !== "example.com");
    assert.equal(real.length, 0, `${path.relative(root, file)} has ${real.length} address(es) outside example.com; put real people in a private source`);
  }
});

test("accounts in this public file edit only the samples in content/", { skip }, () => {
  const { admins } = validateAdminsContent(yaml.parse(fs.readFileSync(path.join(root, "config/admins.yaml"), "utf8")));
  for (const { scope } of admins.flatMap((admin) => admin.assignments)) {
    // One sample by name: no platform scope and no wildcard.
    assert.ok("slug" in scope, `the scope "${scope.type}"`);
    assert.ok(fs.existsSync(path.join(root, "content", `${scope.type}s`, scope.slug)), scope.slug);
  }
});
