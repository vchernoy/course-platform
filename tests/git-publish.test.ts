import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitPublishTarget, publishToGitHub, usableGitPublishTarget } from "../lib/drafts/git-publish";
import { GIT_CHANGED_MSG, GIT_PUBLISHED_MSG, tryPublishLocalDraft } from "../lib/drafts/publish-local";
import { hashPublishedMdxSource } from "../lib/drafts/source-hash";
import { validateSourcesContent } from "../lib/sources";

const TARGET = { repo: "acme/course", ref: "main", repoPath: "classes/content/offerings/c/m/l.mdx", tokenEnv: "GITHUB_TOKEN_PUBLISH_ACME" };
const env = { GITHUB_TOKEN_PUBLISH_ACME: "t0ken" };
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** A fake GitHub holding one file; records the requests. */
function fakeGitHub(text: string | null, putStatus = 200) {
  const calls: { method: string; url: string; body?: Record<string, unknown>; auth?: string }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), auth: headers.authorization });
    if (method === "GET") {
      if (text === null) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({ sha: "abc123", encoding: "base64", content: b64(text) }), { status: 200 });
    }
    return new Response("{}", { status: putStatus });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("publishing drafts as commits to the content repository", () => {
  it("sources.yaml: publish: { tokenEnv } on GitHub sources only", () => {
    const parsed = validateSourcesContent({ customers: [{ id: "acme", sources: [{ repo: "acme/course", publish: { tokenEnv: "GITHUB_TOKEN_PUBLISH_ACME" } }] }] });
    assert.deepEqual(parsed.customers[0]!.sources[0], { id: "acme-course", type: "github", repo: "acme/course", publish: { tokenEnv: "GITHUB_TOKEN_PUBLISH_ACME" } });
    assert.throws(() => validateSourcesContent({ customers: [{ id: "acme", sources: [{ repo: "acme/course", publish: { tokenEnv: "ghp_secretvalue" } }] }] }), /publish.tokenEnv/);
    assert.throws(() => validateSourcesContent({ customers: [{ id: "acme", sources: [{ repo: "acme/course", publish: true }] }] }), /publish must be/);
    assert.throws(() => validateSourcesContent({ customers: [{ id: "acme", sources: [{ dir: "x", publish: { tokenEnv: "A" } }] }] }), /only for GitHub sources/);
    assert.throws(() => validateSourcesContent({ customers: [{ id: "acme", sources: [{ self: true, publish: { tokenEnv: "A" } }] }] }), /not this repository/);
  });

  describe("which file in which repository", () => {
    let tmp: string;
    beforeEach(() => {
      tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-publish-")));
      fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "config/sources.yaml"),
        "customers:\n  - id: acme\n    sources:\n      - repo: acme/course\n        path: classes\n        ref: main\n        publish: { tokenEnv: GITHUB_TOKEN_PUBLISH_ACME }\n      - repo: acme/other\n"
      );
    });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

    it("maps a built file to its repository path; other sources and outside paths get none", () => {
      const file = path.join(tmp, "external-content/acme/acme-course/classes/content/offerings/c/m/l.mdx");
      assert.deepEqual(gitPublishTarget(file, tmp), TARGET);
      assert.equal(gitPublishTarget(path.join(tmp, "external-content/acme/acme-other/content/offerings/d/m/l.mdx"), tmp), null);
      assert.equal(gitPublishTarget(path.join(tmp, "external-content/acme/acme-course/../acme-course-x/a.mdx"), tmp), null);
      assert.equal(gitPublishTarget(path.join(tmp, "content/offerings/c/m/l.mdx"), tmp), null);
      // Without the token, publishing says so instead of falling back to a file write.
      assert.deepEqual(usableGitPublishTarget(file, { projectRoot: tmp, env: {} }), {
        target: null,
        reason: "Publishing isn't set up yet: the GITHUB_TOKEN_PUBLISH_ACME token is missing in this deployment.",
      });
      assert.deepEqual(usableGitPublishTarget(file, { projectRoot: tmp, env }), { target: TARGET });
    });
  });

  it("writes only over the version this build serves, with GitHub's sha and the branch", async () => {
    const gh = fakeGitHub("Hello\r\n");
    assert.equal(await publishToGitHub(TARGET, "Hello, world\n", "Hello\n", "Publish lesson c/l from the admin", { fetch: gh.fetchImpl, env }), "published");
    assert.equal(gh.calls.length, 2);
    assert.equal(gh.calls[0]!.url, "https://api.github.com/repos/acme/course/contents/classes/content/offerings/c/m/l.mdx?ref=main");
    assert.equal(gh.calls[1]!.method, "PUT");
    assert.equal(gh.calls[1]!.auth, "Bearer t0ken");
    assert.deepEqual(gh.calls[1]!.body, { message: "Publish lesson c/l from the admin", content: b64("Hello, world\n"), sha: "abc123", branch: "main" });

    // Changed in the repository since the build, gone, or changed between read and write: nothing written.
    const moved = fakeGitHub("Someone else's edit\n");
    assert.equal(await publishToGitHub(TARGET, "x", "Hello\n", "m", { fetch: moved.fetchImpl, env }), "changed");
    assert.equal(moved.calls.length, 1);
    assert.equal(await publishToGitHub(TARGET, "x", "Hello\n", "m", { fetch: fakeGitHub(null).fetchImpl, env }), "changed");
    assert.equal(await publishToGitHub(TARGET, "x", "Hello\n", "m", { fetch: fakeGitHub("Hello\n", 409).fetchImpl, env }), "changed");
    // Refused for another reason than a change: a reload after the next deploy wouldn't help.
    for (const status of [403, 422]) await assert.rejects(publishToGitHub(TARGET, "x", "Hello\n", "m", { fetch: fakeGitHub("Hello\n", status).fetchImpl, env }), new RegExp(`HTTP ${status}`));
    await assert.rejects(publishToGitHub(TARGET, "x", "Hello\n", "m", { fetch: gh.fetchImpl, env: {} }), /not set/);
  });

  it("publishing a draft: still checks the draft's base hash; a conflict in the repository keeps the draft", async () => {
    const published = "Hello\n";
    const draft = { source: "Hello, world\n", baseHash: hashPublishedMdxSource(published), updatedAt: "2027-01-01T00:00:00Z" };
    // The file must be under a content collection of a root; this one isn't, so publishing refuses.
    let deleted = 0;
    const outside = await tryPublishLocalDraft({
      draft: draft as never,
      publishedSource: published,
      publishedFilePath: path.join(os.tmpdir(), "not-content.mdx"),
      onDeleteDraft: () => void deleted++,
      git: { target: TARGET, message: "m" },
    });
    assert.equal(outside.ok, false);
    assert.equal(deleted, 0);
    // A stale draft never reaches GitHub.
    const stale = await tryPublishLocalDraft({
      draft: { ...draft, baseHash: "old" } as never,
      publishedSource: published,
      publishedFilePath: "/x.mdx",
      onDeleteDraft: () => void deleted++,
      git: { target: TARGET, message: "m" },
    });
    assert.equal(stale.ok, false);
    assert.equal(deleted, 0);
    assert.match(GIT_PUBLISHED_MSG, /next deploy/);
    assert.match(GIT_CHANGED_MSG, /Nothing was published/);
  });
});
