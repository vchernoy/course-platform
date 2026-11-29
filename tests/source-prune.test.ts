import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { keepOnlyPlatformFolders } from "../lib/source-prune";

let dir: string;
const write = (rel: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), "x");
};
const files = (root = dir): string[] =>
  fs.readdirSync(root, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(root, e.name)) : [path.relative(dir, path.join(root, e.name))]
  ).sort();

beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), "prune-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("keepOnlyPlatformFolders", () => {
  it("keeps config/ and content/, drops everything else (raw exports, scripts, README)", () => {
    for (const f of [
      "README.md",
      ".github/workflows/deploy.yml",
      "config/students.yaml",
      "config/enrollments/2027-03/cs_test_x.yaml",
      "content/offerings/a/offering.yaml",
      "imports/xl/raw/contacts.csv",
      "imports/xl/past-students.yaml",
      "imports/xl/build.py",
    ]) write(f);
    keepOnlyPlatformFolders(dir);
    assert.deepEqual(files(), ["config/enrollments/2027-03/cs_test_x.yaml", "config/students.yaml", "content/offerings/a/offering.yaml"]);
  });

  it("with a source path, keeps only that folder's config/ and content/", () => {
    for (const f of ["classes/2027/config/students.yaml", "classes/2027/content/x.mdx", "classes/2027/notes.txt", "classes/2026/config/students.yaml", "config/students.yaml", "private.csv"]) write(f);
    keepOnlyPlatformFolders(dir, "classes/2027");
    assert.deepEqual(files(), ["classes/2027/config/students.yaml", "classes/2027/content/x.mdx"]);
  });
});
