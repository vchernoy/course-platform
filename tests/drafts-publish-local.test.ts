import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CONFLICT_MSG } from "../lib/drafts/publish-messages";
import { assertWritablePublishedMdxPath, CHECK_FAILED_MSG, GIT_FAILED_MSG, GIT_PUBLISHED_MSG, GIT_SETTINGS_HINT, NEWER_DRAFT_KEPT_MSG, tryPublishLocalDraft } from "../lib/drafts/publish-local";
import { LocalFileDraftRepository } from "../lib/drafts/local-file-draft-repository";
import { hashPublishedMdxSource } from "../lib/drafts/source-hash";

describe("hashPublishedMdxSource", () => {
  it("matches SHA-256 hex for UTF-8 input", () => {
    assert.equal(
      hashPublishedMdxSource(""),
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert.equal(
      hashPublishedMdxSource("# Hello\n"),
      hashPublishedMdxSource("# Hello\n")
    );
  });
});

describe("assertWritablePublishedMdxPath", () => {
  it("throws for paths outside content/offerings and content/sites", () => {
    assert.throws(() => assertWritablePublishedMdxPath(path.join(os.tmpdir(), "evil.mdx")), /Refusing to write/);
  });
});

describe("tryPublishLocalDraft", () => {
  async function withTempProject(fn: () => void | Promise<void>) {
    const prev = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "publish-local-"));
    process.chdir(root);
    try {
      await Promise.resolve(fn());
    } finally {
      process.chdir(prev);
    }
  }

  it("returns error when draft missing", async () => {
    const r = await tryPublishLocalDraft({
      draft: null,
      publishedSource: "x",
      publishedFilePath: "/nope",
      onDeleteDraft: () => {},
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /No draft/);
  });

  it("returns error when draft missing baseHash", async () => {
    const r = await tryPublishLocalDraft({
      draft: {
        source: "new",
        updatedAt: "t",
        updatedBy: "u",
        baseHash: null,
      },
      publishedSource: "old",
      publishedFilePath: "/nope",
      onDeleteDraft: () => {},
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /base hash/);
  });

  it("refuses publish on hash mismatch without writing", async () => {
    await withTempProject(async () => {
      fs.mkdirSync(path.join("content", "offerings", "o", "m"), { recursive: true });
      const p = path.join(process.cwd(), "content", "offerings", "o", "m", "l.mdx");
      fs.writeFileSync(p, "# B\n", "utf8");
      let deleted = false;
      const draft = {
        source: "# Draft\n",
        updatedAt: "t",
        updatedBy: "u",
        baseHash: hashPublishedMdxSource("# A\n"),
      };
      const result = await tryPublishLocalDraft({
        draft,
        publishedSource: fs.readFileSync(p, "utf8"),
        publishedFilePath: p,
        onDeleteDraft: () => {
          deleted = true;
        },
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error, CONFLICT_MSG);
      assert.equal(fs.readFileSync(p, "utf8"), "# B\n");
      assert.equal(deleted, false);
    });
  });

  it("overwrites published file and deletes draft on success", async () => {
    await withTempProject(async () => {
      fs.mkdirSync(path.join("content", "sites", "s", "pages"), { recursive: true });
      const p = path.join(process.cwd(), "content", "sites", "s", "pages", "about.mdx");
      const published = "# Original\n";
      fs.writeFileSync(p, published, "utf8");
      const baseHash = hashPublishedMdxSource(published);
      let deleted = false;
      const draft = {
        source: "# Published from draft\n",
        updatedAt: "t",
        updatedBy: "u",
        baseHash,
      };
      const result = await tryPublishLocalDraft({
        draft,
        publishedSource: fs.readFileSync(p, "utf8"),
        publishedFilePath: p,
        onDeleteDraft: async () => {
          deleted = true;
        },
      });
      assert.equal(result.ok, true);
      assert.equal(fs.readFileSync(p, "utf8"), "# Published from draft\n");
      assert.equal(deleted, true);
    });
  });

  it("a draft saved while the publish runs is kept, and the author is told; the version read at the start is published", async () => {
    await withTempProject(async () => {
      const p = path.join(process.cwd(), "content", "sites", "s", "pages", "about.mdx");
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const repo = new LocalFileDraftRepository(path.join(process.cwd(), ".data", "drafts"));
      const target = { kind: "sitePage" as const, parentSlug: "s", pageOrLessonSlug: "about" };
      const publish = async (check?: () => Promise<{ error: null; warnings: null }>) => {
        fs.writeFileSync(p, "# Original\n", "utf8");
        const result = await tryPublishLocalDraft({
          draft: await repo.getDraft(target, "a@x.com"),
          publishedSource: "# Original\n",
          publishedFilePath: p,
          onDeleteDraft: (hash) => repo.deleteDraft(target, "a@x.com", hash),
          check,
        });
        return result;
      };
      await repo.saveDraft(target, "a@x.com", "# First\n", "# Original\n");
      const kept = await publish(async () => {
        await repo.saveDraft(target, "a@x.com", "# Second\n", "# Original\n");
        return { error: null, warnings: null };
      });
      assert.deepEqual(kept, { ok: true, message: `Published locally: content MDX updated.\n\n${NEWER_DRAFT_KEPT_MSG}` });
      assert.equal(fs.readFileSync(p, "utf8"), "# First\n");
      assert.equal((await repo.getDraft(target, "a@x.com"))?.source, "# Second\n");
      assert.deepEqual(await publish(), { ok: true });
      assert.equal(fs.readFileSync(p, "utf8"), "# Second\n");
      assert.equal(await repo.getDraft(target, "a@x.com"), null);
    });
  });

  it("the same when publishing is a commit; a delete that fails says nothing about a newer draft", async (t) => {
    await withTempProject(async () => {
      const p = path.join(process.cwd(), "content", "sites", "s", "pages", "about.mdx");
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, "# Original\n", "utf8");
      t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) =>
        init?.method === "PUT" ? Response.json({}) : Response.json({ sha: "s", encoding: "base64", content: Buffer.from("# Original\n").toString("base64") })
      );
      process.env.TEST_PUBLISH_TOKEN = "t";
      const publish = (onDeleteDraft: Parameters<typeof tryPublishLocalDraft>[0]["onDeleteDraft"]) =>
        tryPublishLocalDraft({
          draft: { source: "# Draft\n", updatedAt: "t", updatedBy: "u", baseHash: hashPublishedMdxSource("# Original\n") },
          publishedSource: "# Original\n",
          publishedFilePath: p,
          onDeleteDraft,
          git: { target: { repo: "o/r", repoPath: "about.mdx", tokenEnv: "TEST_PUBLISH_TOKEN" }, message: "m" },
        });
      try {
        assert.deepEqual(await publish(async () => "kept-newer" as const), { ok: true, message: `${GIT_PUBLISHED_MSG}\n\n${NEWER_DRAFT_KEPT_MSG}` });
        assert.deepEqual(await publish(async () => "deleted" as const), { ok: true, message: GIT_PUBLISHED_MSG });
        assert.deepEqual(await publish(async () => Promise.reject(new Error("down"))), { ok: true, message: GIT_PUBLISHED_MSG });
      } finally {
        delete process.env.TEST_PUBLISH_TOKEN;
      }
    });
  });

  it("a commit GitHub refuses keeps the draft; after a 422 the repository's settings are named too", async (t) => {
    await withTempProject(async () => {
      const p = path.join(process.cwd(), "content", "sites", "s", "pages", "about.mdx");
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, "# Original\n", "utf8");
      const logged = t.mock.method(console, "error", () => {});
      let answer: { read: number; write: number };
      t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) =>
        init?.method === "PUT"
          ? new Response("details", { status: answer.write })
          : Response.json({ sha: "s", encoding: "base64", content: Buffer.from("# Original\n").toString("base64") }, { status: answer.read })
      );
      process.env.TEST_PUBLISH_TOKEN = "t";
      const publish = (read: number, write: number) => {
        answer = { read, write };
        return tryPublishLocalDraft({
          draft: { source: "# Draft\n", updatedAt: "t", updatedBy: "u", baseHash: hashPublishedMdxSource("# Original\n") },
          publishedSource: "# Original\n",
          publishedFilePath: p,
          onDeleteDraft: () => assert.fail("the draft was deleted"),
          git: { target: { repo: "o/r", repoPath: "about.mdx", tokenEnv: "TEST_PUBLISH_TOKEN" }, message: "m" },
        });
      };
      try {
        assert.deepEqual(await publish(200, 422), { ok: false, error: `${GIT_FAILED_MSG} ${GIT_SETTINGS_HINT}` });
        assert.match(GIT_SETTINGS_HINT, /keeps failing.*repository's settings/);
        assert.equal(logged.mock.calls.at(-1)?.arguments[0], "[publish] o/r: GitHub refused the publish (HTTP 422)");
        for (const [read, write] of [[200, 403], [200, 500], [422, 200], [500, 200]] as const) assert.deepEqual(await publish(read, write), { ok: false, error: GIT_FAILED_MSG });
      } finally {
        delete process.env.TEST_PUBLISH_TOKEN;
      }
    });
  });

  /** A draft over content/sites/s/pages/about.mdx, published with this content check. */
  async function publishWithCheck(check: Parameters<typeof tryPublishLocalDraft>[0]["check"], published = "# Original\n", draftOf = published) {
    let out: { result: Awaited<ReturnType<typeof tryPublishLocalDraft>>; file: string; deleted: boolean } | undefined;
    await withTempProject(async () => {
      fs.mkdirSync(path.join("content", "sites", "s", "pages"), { recursive: true });
      const p = path.join(process.cwd(), "content", "sites", "s", "pages", "about.mdx");
      fs.writeFileSync(p, published, "utf8");
      let deleted = false;
      const result = await tryPublishLocalDraft({
        draft: { source: "# Draft\n", updatedAt: "t", updatedBy: "u", baseHash: hashPublishedMdxSource(draftOf) },
        publishedSource: published,
        publishedFilePath: p,
        onDeleteDraft: () => {
          deleted = true;
        },
        check,
      });
      out = { result, file: fs.readFileSync(p, "utf8"), deleted };
    });
    return out!;
  }

  it("content check errors stop the publish: nothing is written and the draft stays", async () => {
    let checked = "";
    const got = await publishWithCheck(async (source) => {
      checked = source;
      return { error: "Line 3: broken", warnings: null };
    });
    assert.equal(checked, "# Draft\n");
    assert.deepEqual(got, { result: { ok: false, error: "Line 3: broken" }, file: "# Original\n", deleted: false });
  });

  it("content check warnings don't stop it, and reach the author", async () => {
    assert.deepEqual(await publishWithCheck(async () => ({ error: null, warnings: "a term is missing" })), {
      result: { ok: true, warnings: "a term is missing" },
      file: "# Draft\n",
      deleted: true,
    });
    assert.deepEqual((await publishWithCheck(async () => ({ error: null, warnings: null }))).result, { ok: true });
  });

  it("a content check that breaks doesn't stop it either, but says the page wasn't checked", async (t) => {
    t.mock.method(console, "error", () => {});
    const got = await publishWithCheck(async () => {
      throw new Error("no parser here");
    });
    assert.deepEqual(got, { result: { ok: true, warnings: CHECK_FAILED_MSG }, file: "# Draft\n", deleted: true });
  });

  it("a stale draft is refused before it is checked", async () => {
    const got = await publishWithCheck(async () => assert.fail("checked"), "# Newer\n", "# Original\n");
    assert.deepEqual(got.result, { ok: false, error: CONFLICT_MSG });
  });
});
