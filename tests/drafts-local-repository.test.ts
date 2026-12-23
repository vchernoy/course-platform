import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  parseDraftMdxFile,
  serializeDraftMdxFile,
} from "../lib/drafts/draft-frontmatter";
import { getDraftStatus } from "../lib/drafts/draft-status";
import { draftEmailBasenames, sanitizeDraftEmailBasename } from "../lib/drafts/email-filename";
import { LocalFileDraftRepository } from "../lib/drafts/local-file-draft-repository";
import { hashPublishedMdxSource } from "../lib/drafts/source-hash";

describe("sanitizeDraftEmailBasename", () => {
  it("maps typical gmail addresses to hyphenated basename", () => {
    assert.equal(sanitizeDraftEmailBasename("jane.doe@gmail.com"), "jane-doe-gmail-com");
    assert.equal(sanitizeDraftEmailBasename("User.Name@Example.COM"), "user-name-example-com");
  });

  it("rejects invalid emails", () => {
    assert.throws(() => sanitizeDraftEmailBasename(""), /Invalid email/);
    assert.throws(() => sanitizeDraftEmailBasename("noperiod"), /Invalid email/);
    assert.throws(() => sanitizeDraftEmailBasename("@nodomain.com"), /Invalid email/);
  });
});

describe("draft file names per admin", () => {
  const target = { kind: "offeringLesson" as const, parentSlug: "course", pageOrLessonSlug: "intro" };
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "draft-keys-"));

  it("no legacy name can equal a current name, and a file at a current name that another admin wrote is never used", async () => {
    const current = draftEmailBasenames("alice@x.com").current;
    assert.match(current, /--[0-9a-f]{16}$/);
    // With a single hyphen, the crafted email alice@x.com-<hash> got exactly alice's current name as its legacy name.
    const crafted = sanitizeDraftEmailBasename(`alice@x.com-${current.slice(-16)}`);
    assert.equal(crafted, current.replace("--", "-"));
    assert.notEqual(crafted, current);
    assert.doesNotMatch(crafted, /--/);
    const root = tmp();
    const repo = new LocalFileDraftRepository(root);
    const fp = path.join(root, "offerings", "course", "intro", `${current}.mdx`);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "mallory@x.com", baseHash: "abc" }, "planted"), "utf8");
    assert.equal(await repo.getDraft(target, "alice@x.com"), null);
    assert.deepEqual(await repo.listDraftsForAdmin("alice@x.com"), []);
    await assert.rejects(repo.saveDraft(target, "alice@x.com", "mine", "# P\n"), /another admin/);
    await repo.deleteDraft(target, "alice@x.com");
    assert.match(fs.readFileSync(fp, "utf8"), /planted/);
  });

  it("emails with the same readable part get different files", async () => {
    const names = ["john.smith@x.com", "john-smith@x.com", "john+smith@x.com"].map((e) => draftEmailBasenames(e).current);
    assert.equal(new Set(names).size, 3);
    assert.equal(draftEmailBasenames("john.smith@x.com").legacy, draftEmailBasenames("john-smith@x.com").legacy);
    const repo = new LocalFileDraftRepository(tmp());
    await repo.saveDraft(target, "john.smith@x.com", "dot", "# P\n");
    await repo.saveDraft(target, "john-smith@x.com", "dash", "# P\n");
    assert.equal((await repo.getDraft(target, "john.smith@x.com"))?.source, "dot");
    assert.equal((await repo.getDraft(target, "john-smith@x.com"))?.source, "dash");
    assert.deepEqual((await repo.listDraftsForAdmin("john.smith@x.com")).map((d) => d.source), ["dot"]);
  });

  it("a draft under the old name is read only by the admin who wrote it, and moves on save", async () => {
    const root = tmp();
    const repo = new LocalFileDraftRepository(root);
    const dir = path.join(root, "offerings", "course", "intro");
    fs.mkdirSync(dir, { recursive: true });
    const legacy = path.join(dir, "john-smith-x-com.mdx");
    fs.writeFileSync(legacy, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "john.smith@x.com", baseHash: "abc" }, "old"));
    assert.equal((await repo.getDraft(target, "John.Smith@x.com"))?.source, "old");
    assert.equal(await repo.getDraft(target, "john-smith@x.com"), null);
    assert.deepEqual((await repo.listDraftsForAdmin("john-smith@x.com")).map((d) => d.source), []);
    assert.deepEqual((await repo.listDraftsForAdmin("john.smith@x.com")).map((d) => d.source), ["old"]);
    // Someone else saving never touches it.
    await repo.saveDraft(target, "john-smith@x.com", "theirs", "# P\n");
    assert.ok(fs.existsSync(legacy));
    // Its author saving moves it to the new name, keeping the base hash.
    await repo.saveDraft(target, "john.smith@x.com", "new", "# P\n");
    assert.ok(!fs.existsSync(legacy));
    const mine = await repo.getDraft(target, "john.smith@x.com");
    assert.equal(mine?.source, "new");
    assert.equal(mine?.baseHash, "abc");
    // Delete removes the old name too.
    fs.writeFileSync(legacy, serializeDraftMdxFile({ updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "john.smith@x.com", baseHash: "abc" }, "old"));
    await repo.deleteDraft(target, "john.smith@x.com");
    assert.ok(!fs.existsSync(legacy));
    assert.equal(await repo.getDraft(target, "john.smith@x.com"), null);
    assert.equal((await repo.getDraft(target, "john-smith@x.com"))?.source, "theirs");
  });

  it("deleting the draft that was published keeps a version saved meanwhile", async () => {
    const repo = new LocalFileDraftRepository(tmp());
    await repo.saveDraft(target, "a@x.com", "published", "# P\n");
    const hash = hashPublishedMdxSource((await repo.getDraft(target, "a@x.com"))!.source);
    await repo.saveDraft(target, "a@x.com", "newer", "# P\n");
    await repo.deleteDraft(target, "a@x.com", hash);
    assert.equal((await repo.getDraft(target, "a@x.com"))?.source, "newer");
    await repo.saveDraft(target, "a@x.com", "published", "# P\n");
    await repo.deleteDraft(target, "a@x.com", hash);
    assert.equal(await repo.getDraft(target, "a@x.com"), null);
    await repo.deleteDraft(target, "a@x.com", hash); // already gone: nothing to do
  });
});

describe("parseDraftMdxFile / serializeDraftMdxFile", () => {
  it("roundtrips body and metadata including baseHash", () => {
    const meta = {
      updatedAt: "2026-05-19T12:00:00.000Z",
      updatedBy: "a@b.co",
      baseHash: "abc123deadbeef",
    };
    const body = '# Hello\n\n**MDX** stays "as-is".\n';
    const file = serializeDraftMdxFile(meta, body);
    const parsed = parseDraftMdxFile(file);
    assert.deepEqual(parsed.meta.updatedAt, meta.updatedAt);
    assert.deepEqual(parsed.meta.updatedBy, meta.updatedBy);
    assert.equal(parsed.meta.baseHash, meta.baseHash);
    assert.equal(parsed.body, body);
  });

  it("parses legacy drafts without baseHash", () => {
    const raw =
      "---\nupdatedAt: x\nupdatedBy: y@z.co\n---\n\nbody\n";
    const parsed = parseDraftMdxFile(raw);
    assert.equal(parsed.meta.baseHash, undefined);
    assert.equal(parsed.body.trim(), "body");
  });

  it("rejects files without frontmatter", () => {
    assert.throws(() => parseDraftMdxFile("# hi"), /must begin with YAML frontmatter/);
  });

  it("rejects missing updatedAt", () => {
    const raw = "---\nupdatedBy: x@y.co\nbaseHash: z\n---\n\nbody\n";
    assert.throws(() => parseDraftMdxFile(raw), /updatedAt/);
  });
});

describe("LocalFileDraftRepository", () => {
  function repo(): LocalFileDraftRepository {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-repo-"));
    return new LocalFileDraftRepository(dir);
  }

  it("saveDraft getDraft deleteDraft roundtrip", async () => {
    const r = repo();
    const target = {
      kind: "offeringLesson" as const,
      parentSlug: "investing-basics-2026-05",
      pageOrLessonSlug: "lesson-1",
    };
    const published = "# Published\n";
    assert.equal(await r.getDraft(target, "u@example.org"), null);
    await r.saveDraft(target, "u@example.org", "# Draft\n", published);
    const got = await r.getDraft(target, "u@example.org");
    assert.ok(got);
    assert.equal(got!.source.trim(), "# Draft");
    assert.equal(got!.updatedBy, "u@example.org");
    assert.ok(got!.updatedAt.length > 10);
    assert.equal(got!.baseHash, hashPublishedMdxSource(published));
    await r.deleteDraft(target, "u@example.org");
    assert.equal(await r.getDraft(target, "u@example.org"), null);
  });

  it("preserves original baseHash on subsequent saves", async () => {
    const r = repo();
    const target = {
      kind: "offeringLesson" as const,
      parentSlug: "investing-basics-2026-05",
      pageOrLessonSlug: "lesson-1",
    };
    const pub1 = "# Original\n";
    const h1 = hashPublishedMdxSource(pub1);
    await r.saveDraft(target, "u@example.org", "# D1\n", pub1);
    assert.equal((await r.getDraft(target, "u@example.org"))!.baseHash, h1);
    await r.saveDraft(target, "u@example.org", "# D2\n", "# Totally different published\n");
    assert.equal((await r.getDraft(target, "u@example.org"))!.baseHash, h1);
    assert.equal((await r.getDraft(target, "u@example.org"))!.source.trim(), "# D2");
  });

  it("rejects invalid parent slug (path traversal / unsafe segments)", async () => {
    const r = repo();
    await assert.rejects(
      async () =>
        r.saveDraft(
          { kind: "offeringLesson", parentSlug: "..", pageOrLessonSlug: "lesson-1" },
          "u@example.org",
          "x",
          "y"
        ),
      /Invalid draft parent slug/
    );
    await assert.rejects(
      async () =>
        r.saveDraft(
          { kind: "sitePage", parentSlug: "demo-site", pageOrLessonSlug: "../oops" },
          "u@example.org",
          "x",
          "y"
        ),
      /Invalid site page slug/
    );
  });

  it("listDraftsForAdmin finds drafts for this admin only", async () => {
    const r = repo();
    await r.saveDraft(
      { kind: "sitePage", parentSlug: "demo-site", pageOrLessonSlug: "about" },
      "alice@example.com",
      "A",
      "pub-a\n"
    );
    await r.saveDraft(
      { kind: "sitePage", parentSlug: "demo-site", pageOrLessonSlug: "index" },
      "bob@example.org",
      "B",
      "pub-b\n"
    );

    const alice = await r.listDraftsForAdmin("alice@example.com");
    assert.equal(alice.length, 1);
    assert.equal(alice[0]!.kind, "sitePage");
    assert.equal(alice[0]!.parentSlug, "demo-site");
    assert.equal(alice[0]!.pageOrLessonSlug, "about");
    assert.equal(alice[0]!.source, "A");

    const bob = await r.listDraftsForAdmin("bob@example.org");
    assert.equal(bob.length, 1);
    assert.equal(bob[0]!.pageOrLessonSlug, "index");
  });
});

describe("getDraftStatus", () => {
  function repo(): LocalFileDraftRepository {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-status-"));
    return new LocalFileDraftRepository(dir);
  }

  const target = { kind: "sitePage" as const, parentSlug: "demo-site", pageOrLessonSlug: "about" };

  it("reports stale when published changes after draft base", async () => {
    const r = repo();
    const pub = "# One\n";
    await r.saveDraft(target, "a@b.co", "draft", pub);
    const stOk = await getDraftStatus(target, "a@b.co", pub, r);
    assert.equal(stOk.hasDraft, true);
    assert.equal(stOk.isStale, false);

    const stStale = await getDraftStatus(target, "a@b.co", "# Two\n", r);
    assert.equal(stStale.isStale, true);
    assert.equal(stStale.currentHash, hashPublishedMdxSource("# Two\n"));
  });

  it("treats legacy draft without baseHash as stale", async () => {
    const r = repo();
    const fp = path.join(
      r.draftRoot,
      "sites",
      "demo-site",
      "about",
      `${sanitizeDraftEmailBasename("a@b.co")}.mdx`
    );
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(
      fp,
      "---\nupdatedAt: t\nupdatedBy: a@b.co\n---\n\nlegacy body\n",
      "utf8"
    );
    const st = await getDraftStatus(target, "a@b.co", "# Published\n", r);
    assert.equal(st.hasDraft, true);
    assert.equal(st.isStale, true);
    assert.equal(st.baseHash, null);
  });
});
