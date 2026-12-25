import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FRESH_SOURCE_PROOF_FILE, freshSourceProof, isFreshGitHubSource, writeFreshSourceProofs } from "../lib/source-provenance";
const source = { id: "content", type: "github" as const, repo: "example/book", ref: "main", path: "book" };
const commit = "a".repeat(40);
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "proof-test-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
describe("fresh source proof", () => {
  it("requires exact tuple and real commit, never trusts an unrelated source", () => {
    assert.equal(isFreshGitHubSource(root, "me", source), false);
    assert.equal(freshSourceProof("me", source, "oops"), null);
    const proof = freshSourceProof("me", source, commit)!;
    writeFreshSourceProofs(root, [proof]);
    assert.equal(isFreshGitHubSource(root, "me", source), true);
    assert.equal(isFreshGitHubSource(root, "other", source), false);
    for (const patch of [{ repo: "other/book" }, { ref: "other" }, { ref: undefined }, { path: "other" }, { id: "other" }]) {
      assert.equal(isFreshGitHubSource(root, "me", { ...source, ...patch }), false);
    }
    assert.doesNotMatch(fs.readFileSync(path.join(root, FRESH_SOURCE_PROOF_FILE), "utf8"), /example\/book|\"main\"/);
    writeFreshSourceProofs(root, []);
    assert.equal(isFreshGitHubSource(root, "me", source), false);
  });
  it("rejects missing, malformed, duplicate and symlink proof; ignores clone/snapshot-controlled files", () => {
    const file = path.join(root, FRESH_SOURCE_PROOF_FILE);
    const nested = path.join(root, "external-content/me/content/source-provenance.json");
    const snapshot = path.join(root, "external-content/me/source-provenance.json");
    const proof = freshSourceProof("me", source, commit)!;
    const valid = JSON.stringify({ version: 1, entries: [proof] });
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, valid); fs.writeFileSync(snapshot, valid);
    assert.equal(isFreshGitHubSource(root, "me", source), false);
    for (const data of ["no-json", JSON.stringify({ version: 2, entries: [proof] }), JSON.stringify({ version: 1, entries: [proof, proof] }), JSON.stringify({ version: 1, entries: [{ ...proof, commit: "invalid" }] })]) {
      fs.writeFileSync(file, data);
      assert.equal(isFreshGitHubSource(root, "me", source), false);
    }
    fs.rmSync(file);
    fs.symlinkSync(nested, file);
    assert.equal(isFreshGitHubSource(root, "me", source), false);
    writeFreshSourceProofs(root, [proof]); // remove unexpected symlink; write platform proof
    assert.equal(isFreshGitHubSource(root, "me", source), true);
    assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(nested, "utf8"), valid);
  });
});
