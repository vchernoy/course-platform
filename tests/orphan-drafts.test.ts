import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { LocalFileDraftRepository } from "../lib/drafts";
import { deleteOrphanDrafts } from "../lib/drafts/orphan-drafts";

it("a deleted page's drafts go, whoever wrote them; other pages' stay; one failure doesn't stop the rest", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orphan-drafts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = new LocalFileDraftRepository(dir);
  const page = (slug: string) => ({ kind: "sitePage", parentSlug: "s", pageOrLessonSlug: slug }) as const;
  for (const who of ["a@example.com", "b@example.com"]) for (const slug of ["old", "other"]) await repo.saveDraft(page(slug), who, "text", "published");

  const logged = t.mock.method(console, "error", () => undefined);
  await deleteOrphanDrafts(page("old"), ["", "a@example.com", "b@example.com", "none@example.com"], repo);
  assert.equal(await repo.getDraft(page("old"), "a@example.com"), null);
  assert.equal(await repo.getDraft(page("old"), "b@example.com"), null);
  assert.equal((await repo.getDraft(page("other"), "a@example.com"))?.source, "text");
  assert.equal(logged.mock.callCount(), 1);
  assert.doesNotMatch(String(logged.mock.calls[0]!.arguments[0]), /@/);
});
