import { test } from "node:test";
import assert from "node:assert/strict";
import { githubSources, sourceKey, sourcesFingerprint } from "../lib/source-fingerprint";
import { validateSourcesContent } from "../lib/sources";

const A = "a".repeat(40);
const B = "b".repeat(40);

test("the fingerprint ignores order and repeats, and changes with any commit", () => {
  const one = sourcesFingerprint([{ repo: "o/x", sha: A }, { repo: "o/y", ref: "main", sha: B }]);
  const two = sourcesFingerprint([{ repo: "o/y", ref: "main", sha: B }, { repo: "o/x", sha: A }, { repo: "o/x", sha: A }]);
  assert.equal(one, two);
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.notEqual(one, sourcesFingerprint([{ repo: "o/x", sha: B }, { repo: "o/y", ref: "main", sha: B }]));
  assert.notEqual(one, sourcesFingerprint([{ repo: "o/x", sha: A }, { repo: "o/y", sha: B }]), "branch is part of the key");
});

test("a source that could not be read never matches a real build", () => {
  assert.notEqual(sourcesFingerprint([{ repo: "o/x", sha: null }]), sourcesFingerprint([{ repo: "o/x", sha: A }]));
});

test("sourceKey is case-insensitive in the repo name and marks the default branch", () => {
  assert.equal(sourceKey("Owner/Repo"), "owner/repo@HEAD");
  assert.equal(sourceKey("owner/repo", "main"), "owner/repo@main");
});

test("githubSources lists each repo/branch once, across customers, and skips self and dir", () => {
  const config = validateSourcesContent({
    customers: [
      { id: "c1", sources: [{ id: "self", self: true }, { id: "u", repo: "o/users", tokenEnv: "T1" }, { id: "d", dir: "x" }] },
      { id: "c2", sources: [{ id: "u2", repo: "o/users" }, { id: "c", repo: "o/content", ref: "main" }] },
    ],
  });
  assert.deepEqual(githubSources(config), [
    { repo: "o/users", ref: undefined, tokenEnv: "T1" },
    { repo: "o/content", ref: "main", tokenEnv: undefined },
  ]);
});
