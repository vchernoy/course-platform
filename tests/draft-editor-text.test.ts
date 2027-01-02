import assert from "node:assert/strict";
import { test } from "node:test";
import type { DraftStatus } from "../lib/drafts/draft-status";
import { publishBlockedReason, shortHash, staleDraftWarning } from "../lib/drafts/draft-status-text";
import { afterRefresh, draftVersion, isUnsaved, serverText, type ServerText } from "../lib/drafts/editor-text";
import { CONFLICT_MSG, publishedMessage } from "../lib/drafts/publish-messages";

const noDraft: DraftStatus = { hasDraft: false, isStale: false, baseHash: null, currentHash: "now", updatedAt: null, updatedBy: null };
const draft: DraftStatus = { hasDraft: true, isStale: false, baseHash: "now", currentHash: "now", updatedAt: "2027-01-01", updatedBy: "owner@example.com" };
const on = (source: string, publishedHash: string | null = "now"): ServerText => ({ source, publishedHash });

test("a draft builds on the published text it was started from, the published file on itself", () => {
  assert.deepEqual(serverText("# Draft", { ...draft, isStale: true, baseHash: "before" }), on("# Draft", "before"));
  assert.deepEqual(serverText("# Draft", { ...draft, isStale: true, baseHash: null }), on("# Draft", null));
  assert.deepEqual(serverText("# Page", noDraft), on("# Page", "now"));
});

test("another save, a discard, a publish and a changed published file are each another version", () => {
  const versions = [
    draft,
    { ...draft, updatedAt: "2027-01-02" },
    { ...draft, isStale: true, currentHash: "later" },
    { ...draft, isStale: true, baseHash: null },
    noDraft,
    { ...noDraft, currentHash: "later" },
  ].map(draftVersion);
  assert.equal(new Set(versions).size, versions.length);
  assert.equal(draftVersion({ ...draft }), draftVersion(draft));
});

test("after a refresh the editor takes the server's text when it has nothing unsaved", () => {
  const editor = { text: "# Page", builtOn: on("# Page") };
  assert.equal(isUnsaved(editor), false);
  assert.deepEqual(afterRefresh(editor, on("# Other tab")), { text: "# Other tab", builtOn: on("# Other tab") });
  // Also when the text is the same and only the published file under it changed.
  assert.deepEqual(afterRefresh(editor, on("# Page", "later")), { text: "# Page", builtOn: on("# Page", "later") });
});

test("unsaved text stays, and builds on the server's text when that is the one it was changed from", () => {
  const editor = { text: "# Page 2 more", builtOn: on("# Page 2") };
  assert.equal(isUnsaved(editor), true);
  const next = afterRefresh(editor, on("# Page 2", "later"));
  assert.deepEqual(next, { text: "# Page 2 more", builtOn: on("# Page 2", "later") });
  assert.equal(isUnsaved(next), true);
});

test("text that the server has by now is no longer unsaved", () => {
  const next = afterRefresh({ text: "# Page 2", builtOn: on("# Page") }, on("# Page 2"));
  assert.deepEqual(next, { text: "# Page 2", builtOn: on("# Page 2") });
  assert.equal(isUnsaved(next), false);
});

test("unsaved text keeps what it builds on when the server has another text, so that the next save asks", () => {
  const editor = { text: "# Mine", builtOn: on("# Page", "before") };
  assert.deepEqual(afterRefresh(editor, on("# Other tab")), editor);
  // The change was taken back by hand after the other tab saved: nothing to keep.
  assert.deepEqual(afterRefresh({ ...editor, text: "# Page" }, on("# Other tab")).text, "# Other tab");
  // An empty text is a text.
  assert.deepEqual(afterRefresh({ ...editor, text: "" }, on("# Other tab")), { ...editor, text: "" });
});

test("publishing is blocked by the page's own reason first, then by the draft", () => {
  assert.equal(publishBlockedReason(draft, null), null);
  assert.equal(publishBlockedReason(draft, ""), null);
  for (const status of [draft, noDraft, { ...draft, isStale: true }]) assert.equal(publishBlockedReason(status, "Only owners."), "Only owners.");
  // The same reason as the warning in the status.
  for (const baseHash of ["before", null]) {
    const stale = { ...draft, isStale: true, baseHash };
    assert.equal(publishBlockedReason(stale, null), staleDraftWarning(stale));
  }
  for (const status of [noDraft, { ...draft, baseHash: null }]) assert.equal(publishBlockedReason(status, null), "Save a draft with base hash before publishing.");
});

test("a stale draft has a warning, and one without a base hash its own", () => {
  assert.equal(staleDraftWarning(noDraft), null);
  assert.equal(staleDraftWarning(draft), null);
  assert.equal(staleDraftWarning({ ...draft, isStale: true, baseHash: "before" }), CONFLICT_MSG);
  assert.match(staleDraftWarning({ ...draft, isStale: true, baseHash: null })!, /predates base-hash metadata/);
});

test("a long hash is shown by its ends", () => {
  assert.equal(shortHash("1234567890123"), "12345678…0123");
  assert.equal(shortHash("123456789012"), "123456789012");
});

test("after a publish the editor says what the server said, and what to look at", () => {
  assert.equal(publishedMessage({}), "Published locally: content MDX updated and draft removed.");
  assert.equal(publishedMessage({ message: "Committed." }), "Committed.");
  assert.equal(publishedMessage({ message: "Committed.", warnings: "Line 3: no such page." }), "Committed.\n\nLine 3: no such page.");
});
