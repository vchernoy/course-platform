import assert from "node:assert/strict";
import { test } from "node:test";
import { hashPublishedMdxSource } from "../lib/drafts/source-hash";
import type { DraftRepository, DraftStored, DraftTarget } from "../lib/drafts/types";
import { othersDrafts } from "../lib/others-drafts";

const target: DraftTarget = { kind: "offeringLesson", parentSlug: "course", pageOrLessonSlug: "intro" };
const published = "# Intro\n";

function repoWith(drafts: Record<string, DraftStored>): DraftRepository {
  return {
    getDraft: async (_t, email) => drafts[email] ?? null,
    saveDraft: async () => {},
    deleteDraft: async () => "deleted",
    listDraftsForAdmin: async () => [],
  };
}

test("othersDrafts lists other authors' drafts, newest first, and flags stale ones", async () => {
  const fresh = hashPublishedMdxSource(published);
  const repo = repoWith({
    "owner@example.com": { source: "mine", updatedAt: "2026-01-03", updatedBy: "owner@example.com", baseHash: fresh },
    "ed@example.com": { source: "ed", updatedAt: "2026-01-02", updatedBy: "ed@example.com", baseHash: fresh },
    "old@example.com": { source: "old", updatedAt: "2026-01-01", updatedBy: "old@example.com", baseHash: "abc" },
  });
  const got = await othersDrafts(repo, target, ["Owner@example.com", "ed@example.com", "old@example.com", "none@example.com"], "owner@example.com", published);
  assert.deepEqual(
    got.map((d) => [d.author, d.stale]),
    [
      ["ed@example.com", false],
      ["old@example.com", true],
    ]
  );
  assert.equal(got[0]!.sourceHash, hashPublishedMdxSource("ed"));
});
