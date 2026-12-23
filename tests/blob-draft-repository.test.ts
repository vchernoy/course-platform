import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobDraftSdk } from "../lib/drafts/blob-draft-repository";
import { BlobDraftRepository } from "../lib/drafts/blob-draft-repository";
import { hashPublishedMdxSource } from "../lib/drafts/source-hash";

function utf8Stream(s: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(s));
      controller.close();
    },
  });
}

describe("BlobDraftRepository (mock SDK)", () => {
  const fakeUploadedAt = new Date("2026-05-19T12:00:00.000Z");

  it("saveDraft getDraft deleteDraft roundtrip", async () => {
    const bodies = new Map<string, string>();

    const sdk = {
      put: async (pathname: string, body: string | ReadableStream | Blob) => {
        bodies.set(pathname, typeof body === "string" ? body : "");
        return {
          pathname,
          url: `https://fake.blob.vercel-storage.com/${pathname}`,
          downloadUrl: "",
          contentType: "text/markdown",
          contentDisposition: "",
          etag: "",
        };
      },
      get: async (pathname: string) => {
        const raw = bodies.get(pathname);
        if (raw === undefined) return null;
        return {
          statusCode: 200,
          stream: utf8Stream(raw),
          headers: new Headers(),
          blob: {
            url: `https://fake.blob.vercel-storage.com/${pathname}`,
            downloadUrl: "",
            pathname,
            contentType: "text/markdown",
            contentDisposition: "",
            cacheControl: "",
            size: raw.length,
            uploadedAt: fakeUploadedAt,
            etag: "",
          },
        };
      },
      head: async (pathname: string) => ({
        url: `https://fake.blob.vercel-storage.com/${pathname}`,
        downloadUrl: "",
        pathname,
        size: 0,
        contentType: "",
        contentDisposition: "",
        cacheControl: "",
        uploadedAt: fakeUploadedAt,
        etag: "",
      }),
      del: async (pathname: string) => {
        bodies.delete(pathname);
      },
      list: async (opts: { prefix?: string }) => {
        const prefix = opts.prefix ?? "";
        const keys = [...bodies.keys()].filter((k) => k.startsWith(prefix));
        return {
          blobs: keys.map((pathname) => ({
            pathname,
            url: "",
            downloadUrl: "",
            size: 0,
            uploadedAt: fakeUploadedAt,
            etag: "",
          })),
          cursor: "",
          hasMore: false,
        };
      },
    } as BlobDraftSdk;

    const repo = new BlobDraftRepository(sdk);
    const target = {
      kind: "offeringLesson" as const,
      parentSlug: "investing-basics-2026-05",
      pageOrLessonSlug: "lesson-1",
    };
    const published = "# Published\n";
    assert.equal(await repo.getDraft(target, "u@example.org"), null);
    await repo.saveDraft(target, "u@example.org", "# Draft\n", published);
    const got = await repo.getDraft(target, "u@example.org");
    assert.ok(got);
    assert.equal(got!.source.trim(), "# Draft");
    assert.equal(got!.updatedBy, "u@example.org");
    assert.ok(got!.updatedAt.length > 10);
    assert.equal(got!.baseHash, hashPublishedMdxSource(published));
    await repo.deleteDraft(target, "u@example.org");
    assert.equal(await repo.getDraft(target, "u@example.org"), null);
  });

  it("listDraftsForAdmin gathers blobs for one admin basename", async () => {
    const bodies = new Map<string, string>();

    const sdk = {
      put: async (pathname: string, body: string | ReadableStream | Blob) => {
        bodies.set(pathname, typeof body === "string" ? body : "");
        return {
          pathname,
          url: `https://fake.blob.vercel-storage.com/${pathname}`,
          downloadUrl: "",
          contentType: "",
          contentDisposition: "",
          etag: "",
        };
      },
      get: async (pathname: string) => {
        const raw = bodies.get(pathname);
        if (raw === undefined) return null;
        return {
          statusCode: 200,
          stream: utf8Stream(raw),
          headers: new Headers(),
          blob: {
            url: `https://fake.blob.vercel-storage.com/${pathname}`,
            downloadUrl: "",
            pathname,
            contentType: "",
            contentDisposition: "",
            cacheControl: "",
            size: raw.length,
            uploadedAt: fakeUploadedAt,
            etag: "",
          },
        };
      },
      head: async (pathname: string) => ({
        url: `https://fake.blob.vercel-storage.com/${pathname}`,
        downloadUrl: "",
        pathname,
        size: 0,
        contentType: "",
        contentDisposition: "",
        cacheControl: "",
        uploadedAt: fakeUploadedAt,
        etag: "",
      }),
      del: async () => {},
      list: async (opts: { prefix?: string }) => {
        const prefix = opts.prefix ?? "";
        const keys = [...bodies.keys()].filter((k) => k.startsWith(prefix));
        return {
          blobs: keys.map((pathname) => ({
            pathname,
            url: "",
            downloadUrl: "",
            size: 0,
            uploadedAt: fakeUploadedAt,
            etag: "",
          })),
          cursor: "",
          hasMore: false,
        };
      },
    } as BlobDraftSdk;

    const repo = new BlobDraftRepository(sdk);
    const email = "alice@example.com";
    await repo.saveDraft(
      { kind: "offeringLesson", parentSlug: "o1", pageOrLessonSlug: "les-a" },
      email,
      "OA",
      "pa\n"
    );
    await repo.saveDraft(
      { kind: "sitePage", parentSlug: "s1", pageOrLessonSlug: "about" },
      email,
      "SB",
      "pb\n"
    );

    const listed = await repo.listDraftsForAdmin(email);
    assert.equal(listed.length, 2);
    assert.equal(listed.some((r) => r.kind === "offeringLesson" && r.source === "OA"), true);
    assert.equal(listed.some((r) => r.kind === "sitePage" && r.source === "SB"), true);
  });

  it("old-name drafts: read only by their author, moved on save, never someone else's", async () => {
    const bodies = new Map<string, string>();
    const sdk = {
      put: async (pathname: string, body: string) => (bodies.set(pathname, body), { pathname }),
      get: async (pathname: string) => {
        const raw = bodies.get(pathname);
        return raw === undefined ? null : { statusCode: 200, stream: utf8Stream(raw) };
      },
      head: async (pathname: string) => ({ url: pathname }),
      del: async (pathname: string) => void bodies.delete(pathname),
      list: async (opts: { prefix?: string }) => ({ blobs: [...bodies.keys()].filter((k) => k.startsWith(opts.prefix ?? "")).map((pathname) => ({ pathname })), cursor: "", hasMore: false }),
    } as unknown as BlobDraftSdk;
    const { serializeDraftMdxFile } = await import("../lib/drafts/draft-frontmatter");
    const repo = new BlobDraftRepository(sdk);
    const target = { kind: "offeringLesson" as const, parentSlug: "course", pageOrLessonSlug: "intro" };
    const legacy = "drafts/offerings/course/intro/john-smith-x-com.mdx";
    bodies.set(legacy, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "john.smith@x.com", baseHash: "abc" }, "old"));
    assert.equal((await repo.getDraft(target, "john.smith@x.com"))?.source.trim(), "old");
    assert.equal(await repo.getDraft(target, "john-smith@x.com"), null);
    assert.deepEqual((await repo.listDraftsForAdmin("john-smith@x.com")).length, 0);
    await repo.saveDraft(target, "john-smith@x.com", "theirs", "# P\n");
    assert.ok(bodies.has(legacy));
    await repo.saveDraft(target, "john.smith@x.com", "new", "# P\n");
    assert.ok(!bodies.has(legacy));
    const mine = await repo.getDraft(target, "john.smith@x.com");
    assert.equal(mine?.source.trim(), "new");
    assert.equal(mine?.baseHash, "abc");
    assert.deepEqual((await repo.listDraftsForAdmin("john.smith@x.com")).map((d) => d.source.trim()), ["new"]);
    assert.equal((await repo.getDraft(target, "john-smith@x.com"))?.source.trim(), "theirs");
  });

  it("a blob at this admin's current name that another admin wrote is not read, listed, overwritten or deleted", async () => {
    const bodies = new Map<string, string>();
    const sdk = {
      put: async (pathname: string, body: string) => (bodies.set(pathname, body), { pathname }),
      get: async (pathname: string) => {
        const raw = bodies.get(pathname);
        return raw === undefined ? null : { statusCode: 200, stream: utf8Stream(raw) };
      },
      head: async (pathname: string) => ({ url: pathname }),
      del: async (pathname: string) => void bodies.delete(pathname),
      list: async (opts: { prefix?: string }) => ({ blobs: [...bodies.keys()].filter((k) => k.startsWith(opts.prefix ?? "")).map((pathname) => ({ pathname })), cursor: "", hasMore: false }),
    } as unknown as BlobDraftSdk;
    const { serializeDraftMdxFile } = await import("../lib/drafts/draft-frontmatter");
    const { draftEmailBasenames } = await import("../lib/drafts/email-filename");
    const repo = new BlobDraftRepository(sdk);
    const target = { kind: "offeringLesson" as const, parentSlug: "course", pageOrLessonSlug: "intro" };
    const pathname = `drafts/offerings/course/intro/${draftEmailBasenames("alice@x.com").current}.mdx`;
    bodies.set(pathname, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "mallory@x.com", baseHash: "abc" }, "planted"));
    assert.equal(await repo.getDraft(target, "alice@x.com"), null);
    assert.deepEqual(await repo.listDraftsForAdmin("alice@x.com"), []);
    await assert.rejects(repo.saveDraft(target, "alice@x.com", "mine", "# P\n"), /another admin/);
    await repo.deleteDraft(target, "alice@x.com");
    assert.match(bodies.get(pathname)!, /planted/);
  });

  it("deleting the draft that was published keeps a version saved meanwhile, even while the cache has the old one", async () => {
    const bodies = new Map<string, string>();
    const cache = new Map<string, string>();
    let down = false;
    const sdk = {
      put: async (pathname: string, body: string) => (bodies.set(pathname, body), { pathname }),
      get: async (pathname: string, opts: { useCache?: boolean }) => {
        if (opts.useCache === false && down) throw new Error("HTTP 500");
        const raw = opts.useCache === false ? bodies.get(pathname) : (cache.get(pathname) ?? bodies.get(pathname));
        return raw === undefined ? null : { statusCode: 200, stream: utf8Stream(raw) };
      },
      head: async (pathname: string) => ({ url: pathname }),
      del: async (pathname: string) => void bodies.delete(pathname),
      list: async () => ({ blobs: [], cursor: "", hasMore: false }),
    } as unknown as BlobDraftSdk;
    const { serializeDraftMdxFile } = await import("../lib/drafts/draft-frontmatter");
    const repo = new BlobDraftRepository(sdk);
    const target = { kind: "offeringLesson" as const, parentSlug: "course", pageOrLessonSlug: "intro" };
    await repo.saveDraft(target, "a@x.com", "published", "# P\n");
    const [pathname, first] = [...bodies.entries()][0]!;
    const hash = hashPublishedMdxSource((await repo.getDraft(target, "a@x.com"))!.source);
    cache.set(pathname, first);
    await repo.saveDraft(target, "a@x.com", "newer", "# P\n");
    assert.equal((await repo.getDraft(target, "a@x.com"))!.source.trim(), "published");
    assert.equal((await repo.getDraft(target, "a@x.com", { fresh: true }))!.source.trim(), "newer"); // what publishing reads
    down = true;
    assert.equal((await repo.getDraft(target, "a@x.com", { fresh: true }))!.source.trim(), "published");
    down = false;
    assert.equal(await repo.deleteDraft(target, "a@x.com", hash), "kept-newer");
    assert.match(bodies.get(pathname)!, /newer/);
    bodies.set(pathname, first);
    assert.equal(await repo.deleteDraft(target, "a@x.com", hash), "deleted");
    assert.equal(bodies.size, 0);
    // Deleted, though the cache still has it: nothing to publish.
    assert.ok(await repo.getDraft(target, "a@x.com"));
    assert.equal(await repo.getDraft(target, "a@x.com", { fresh: true }), null);
    // A draft still under the old file name.
    const legacy = "drafts/offerings/course/intro/a-x-com.mdx";
    bodies.set(legacy, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "a@x.com", baseHash: "abc" }, "old"));
    await repo.deleteDraft(target, "a@x.com", hash);
    assert.ok(bodies.has(legacy));
    // Deleted by a save elsewhere, though the cache still has it: nothing to publish either.
    cache.clear();
    cache.set(legacy, bodies.get(legacy)!);
    const old = bodies.get(legacy)!;
    bodies.delete(legacy);
    assert.ok(await repo.getDraft(target, "a@x.com"));
    assert.equal(await repo.getDraft(target, "a@x.com", { fresh: true }), null);
    bodies.set(legacy, old);
    assert.equal((await repo.getDraft(target, "a@x.com", { fresh: true }))!.source.trim(), "old");
    cache.clear();
    await repo.deleteDraft(target, "a@x.com", hashPublishedMdxSource((await repo.getDraft(target, "a@x.com"))!.source));
    assert.equal(bodies.size, 0);
    // A new draft starts from the published file of now, not from a deleted draft that the cache still has.
    cache.set(pathname, first);
    await repo.saveDraft(target, "a@x.com", "again", "# New\n");
    assert.equal((await repo.getDraft(target, "a@x.com", { fresh: true }))!.baseHash, hashPublishedMdxSource("# New\n"));
  });
});
