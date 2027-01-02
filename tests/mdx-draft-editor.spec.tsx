/** What the admin's draft editor shows for each state of a draft. Its requests are in tests/browser/editor-*.pw.ts. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DraftStatus } from "@/lib/drafts/draft-status";
import { CONFLICT_MSG } from "@/lib/drafts/publish-messages";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/admin-preview-lesson-action", () => ({ previewLessonMdxAction: async () => undefined }));
vi.mock("@/lib/admin-preview-site-action", () => ({ previewSiteMdxAction: async () => undefined }));
vi.mock("@/lib/draft-lesson-actions", () => ({ saveLessonDraftAction: async () => undefined }));
vi.mock("@/lib/draft-site-actions", () => ({ saveSitePageDraftAction: async () => undefined }));

import { AdminMdxDraftEditor, type AdminMdxDraftEditorProps, type AdminMdxPreviewResult } from "@/components/admin/AdminMdxDraftEditor";

const PUBLISHED = `aaaaaaaa${"0".repeat(52)}1111`;
const BASE = `bbbbbbbb${"0".repeat(52)}2222`;
const noDraft: DraftStatus = { hasDraft: false, isStale: false, baseHash: null, currentHash: PUBLISHED, updatedAt: null, updatedBy: null };
const draft: DraftStatus = { hasDraft: true, isStale: false, baseHash: PUBLISHED, currentHash: PUBLISHED, updatedAt: "2027-01-01T10:00:00.000Z", updatedBy: "owner@example.com" };
const stale: DraftStatus = { ...draft, isStale: true, baseHash: BASE };
const oldDraft: DraftStatus = { ...draft, isStale: true, baseHash: null };

type Common = Pick<AdminMdxDraftEditorProps, "draftStatus" | "initialPreview" | "localPublishDisabledReason" | "publishMode" | "previewLabel" | "sourceHeading">;
const common = { initialSource: "# Page", initialPreview: { ok: true, html: "<p>Drawn</p>" } satisfies AdminMdxPreviewResult, draftStatus: draft, helpText: "How saving works." };
const site = (props: Partial<Common> & { pythonPreviewAllowed?: boolean } = {}) =>
  renderToStaticMarkup(<AdminMdxDraftEditor variant="site" siteSlug="s" pageSlug="p" {...common} {...props} />);
const lesson = (props: Partial<Common> = {}) =>
  renderToStaticMarkup(<AdminMdxDraftEditor variant="lesson" offeringSlug="o" lessonSlug="l" {...common} {...props} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** The attributes of a button and the words on it. */
const button = (html: string, label: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].find((m) => m[2] === label)?.[1];
const title = (attributes = "") => /title="([^"]*)"/.exec(attributes)?.[1];
const isOff = (attributes = "") => / disabled=""/.test(attributes);

describe("the status of the draft", () => {
  it("says whether the text is a draft or the published file", () => {
    expect(text(site())).toContain("Editing local draft (textarea reflects draft body when saved).");
    const published = text(site({ draftStatus: noDraft }));
    expect(published).toContain("Editing published file from disk");
    expect(published).not.toContain("Draft author");
  });
  it("shows when and by whom the draft was saved, and short hashes", () => {
    const shown = text(site({ draftStatus: stale }));
    expect(shown).toContain("Draft updated 2027-01-01T10:00:00.000Z Draft author owner@example.com");
    expect(shown).toContain("Published hash (current) aaaaaaaa…1111 Draft base hash bbbbbbbb…2222");
  });
  it("leaves a hash that is short already as it is", () => {
    expect(text(site({ draftStatus: { ...draft, baseHash: "123456789012", currentHash: "1234567890123" } }))).toContain("(current) 12345678…0123 Draft base hash 123456789012 ");
  });
  it("warns about a stale draft, and about one without a base hash", () => {
    expect(text(site())).not.toContain(CONFLICT_MSG);
    expect(text(site({ draftStatus: stale }))).toContain(CONFLICT_MSG);
    const old = text(site({ draftStatus: oldDraft }));
    expect(old).toContain("Draft base hash — (save draft again)");
    expect(old).toContain("Draft predates base-hash metadata. Save the draft again before publishing.");
  });
});

describe("the Publish button", () => {
  const publish = (props: Partial<Common>) => button(site(props), "Publish locally");

  it("is on for a draft of the published text, without a title", () => {
    expect(isOff(publish({}))).toBe(false);
    expect(title(publish({}))).toBeUndefined();
  });
  it("is off without such a draft, and its title says why", () => {
    const reasons: [DraftStatus, string][] = [
      [noDraft, "Save a draft with base hash before publishing."],
      [{ ...draft, baseHash: null }, "Save a draft with base hash before publishing."],
      [stale, CONFLICT_MSG],
      [oldDraft, "Draft predates base-hash metadata. Save the draft again before publishing."],
    ];
    for (const [draftStatus, why] of reasons) {
      expect(isOff(publish({ draftStatus })), why).toBe(true);
      expect(title(publish({ draftStatus }))).toBe(why);
    }
  });
  it("the page's own reason comes before the draft's", () => {
    for (const draftStatus of [draft, stale, noDraft]) {
      const off = publish({ draftStatus, localPublishDisabledReason: "Only owners can publish." });
      expect(isOff(off)).toBe(true);
      expect(title(off)).toBe("Only owners can publish.");
    }
    expect(isOff(publish({ localPublishDisabledReason: null }))).toBe(false);
  });
  it("is named after what it does", () => {
    expect(button(site({ publishMode: "git" }), "Publish")).toBeDefined();
    expect(button(site({ publishMode: "git" }), "Publish locally")).toBeUndefined();
  });
});

describe("the text and its preview", () => {
  it("has the page's words, or its own", () => {
    expect(text(lesson())).toMatch(/ MDX source .* Preview .*How saving works\./);
    const named = lesson({ previewLabel: "Show it", sourceHeading: "Lesson text" });
    expect(button(named, "Show it")).toBeDefined();
    expect(text(named)).toContain(" Lesson text ");
    expect(text(named)).not.toContain("MDX source");
  });
  it("offers a lesson the starters of a lesson", () => {
    expect(text(lesson())).toContain("self-test");
    expect(text(site())).not.toContain("self-test");
  });
  it("shows why there is no preview in its place", () => {
    const failed = site({ initialPreview: { ok: false, error: "Line 3: <Foo> isn't known." } });
    expect(failed).toMatch(/role="alert"[^>]*>Line 3: &lt;Foo&gt; isn&#x27;t known\.</);
    expect(failed).not.toContain("Drawn");
    expect(site()).toContain("<p>Drawn</p>");
    expect(site()).not.toContain('role="alert"');
  });
  it("offers Python colors only on a site that may have them, and shows their notices only with them", () => {
    const colored = { ok: true, html: "<p>Drawn</p>", highlightPython: true } as const;
    const label = "Preview trusted Python code with colors";
    expect(button(site({ pythonPreviewAllowed: true }), label)).toBeDefined();
    expect(button(site(), label)).toBeUndefined();
    expect(button(lesson(), label)).toBeUndefined();
    const notices = "Python syntax highlighting notices";
    expect(site({ pythonPreviewAllowed: true, initialPreview: colored })).toContain(notices);
    expect(site({ pythonPreviewAllowed: true })).not.toContain(notices);
    expect(site({ initialPreview: colored })).not.toContain(notices);
    expect(lesson({ initialPreview: colored })).not.toContain(notices);
  });
});
