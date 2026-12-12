import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { readGoodSnapshot, restoreGoodSnapshot, saveGoodSnapshot } from "../lib/source-freeze";

let root: string;
const put = (p: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
  fs.writeFileSync(path.join(root, p), s);
};
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "source-freeze-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("last good sources per customer", () => {
  it("saves, skips the same commits, and restores only that customer", () => {
    put("external-content/a/users/config/students.yaml", "v1");
    put("external-content/b/users/config/students.yaml", "b1");
    const now = new Date("2027-01-01T00:00:00Z");
    assert.equal(saveGoodSnapshot(root, "a", ["x@HEAD=2", "y@HEAD=1"], now), "saved");
    assert.deepEqual(readGoodSnapshot(root, "a"), { savedAt: "2027-01-01T00:00:00.000Z", commits: ["x@HEAD=2", "y@HEAD=1"] });
    assert.equal(saveGoodSnapshot(root, "a", ["y@HEAD=1", "x@HEAD=2"]), "unchanged");
    // A broken build of customer a: their folder goes back to the good copy; b is untouched.
    put("external-content/a/users/config/students.yaml", "broken");
    put("external-content/a/users/config/extra.yaml", "new file");
    put("external-content/b/users/config/students.yaml", "b2");
    assert.equal(restoreGoodSnapshot(root, "a")?.savedAt, "2027-01-01T00:00:00.000Z");
    assert.equal(read("external-content/a/users/config/students.yaml"), "v1");
    assert.ok(!fs.existsSync(path.join(root, "external-content/a/users/config/extra.yaml")));
    assert.ok(!fs.existsSync(path.join(root, "external-content/a/.snapshot.json")));
    assert.equal(read("external-content/b/users/config/students.yaml"), "b2");
  });

  it("new commits replace the copy; no copy restores nothing; a customer without fetched sources keeps none", () => {
    put("external-content/a/users/config/students.yaml", "v1");
    saveGoodSnapshot(root, "a", ["x@HEAD=1"]);
    put("external-content/a/users/config/students.yaml", "v2");
    assert.equal(saveGoodSnapshot(root, "a", ["x@HEAD=2"]), "saved");
    put("external-content/a/users/config/students.yaml", "broken");
    restoreGoodSnapshot(root, "a");
    assert.equal(read("external-content/a/users/config/students.yaml"), "v2");
    assert.equal(restoreGoodSnapshot(root, "nobody"), null);
    fs.rmSync(path.join(root, "external-content/a"), { recursive: true });
    assert.equal(saveGoodSnapshot(root, "a", []), "nothing");
    assert.equal(readGoodSnapshot(root, "a"), null);
  });
});
