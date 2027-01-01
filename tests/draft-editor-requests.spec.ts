/** What the draft editor sends to the server, and the question before it replaces another text there. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftMutationResult, SeenTexts } from "@/lib/draft-action-result";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";

/** The actions called, with their arguments. */
const calls = vi.hoisted((): unknown[][] => []);
const action = vi.hoisted(() => (name: string) => async (...args: unknown[]) => {
  calls.push([name, ...args]);
  return { from: name };
});
vi.mock("@/lib/admin-preview-lesson-action", () => ({ previewLessonMdxAction: action("preview lesson") }));
vi.mock("@/lib/admin-preview-site-action", () => ({ previewSiteMdxAction: action("preview site page") }));
vi.mock("@/lib/draft-lesson-actions", () => ({
  saveLessonDraftAction: action("save lesson"),
  discardLessonDraftAction: action("discard lesson"),
  summarizeLessonDraftAction: action("summarize lesson"),
  publishLessonDraftLocally: action("publish lesson"),
}));
vi.mock("@/lib/draft-site-actions", () => ({
  saveSitePageDraftAction: action("save site page"),
  discardSitePageDraftAction: action("discard site page"),
  summarizeSitePageDraftAction: action("summarize site page"),
  publishSitePageDraftLocally: action("publish site page"),
}));
vi.mock("@/lib/active-block-preview", () => ({ askActiveBlock: action("preview block") }));

import { draftPageClient, type DraftPage } from "@/lib/draft-page-client";
import { saveEditorText } from "@/lib/drafts/save-editor-text";
import { sourceHashInBrowser } from "@/lib/drafts/source-hash-client";

beforeEach(() => void (calls.length = 0));
afterEach(() => vi.unstubAllGlobals());

describe("the requests for a page", () => {
  const selection = { kind: "data", name: "market" } as const;
  const pages: [string, DraftPage, string, string][] = [
    ["lesson", { variant: "lesson", offeringSlug: "o", lessonSlug: "l" }, "o", "l"],
    ["site page", { variant: "site", siteSlug: "s", pageSlug: "p" }, "s", "p"],
  ];
  it.each(pages)("a %s has its own actions", async (what, page, parent, slug) => {
    const client = draftPageClient(page);
    expect(await client.save("# Page", { sourceHash: "a", publishedHash: null })).toEqual({ from: `save ${what}` });
    await client.save("# Page");
    await client.discard();
    await client.summarize("seen");
    await client.publish({ sourceHash: "a", publishedHash: "b" });
    await client.publish();
    expect(calls).toEqual([
      [`save ${what}`, parent, slug, "# Page", { sourceHash: "a", publishedHash: null }],
      [`save ${what}`, parent, slug, "# Page", undefined],
      [`discard ${what}`, parent, slug],
      // The draft is the admin's own: no author.
      [`summarize ${what}`, parent, slug, undefined, "seen"],
      [`publish ${what}`, parent, slug, undefined, "a", "b"],
      [`publish ${what}`, parent, slug, undefined, undefined, undefined],
    ]);
  });
  it("only a site page is asked for with Python colors", async () => {
    for (const [, page] of pages) await draftPageClient(page).preview("# Page", true);
    expect(calls).toEqual([["preview lesson", "o", "l", "# Page"], ["preview site page", "s", "p", "# Page", true]]);
  });
  it("one calculator is asked for with the page it is on", async () => {
    for (const [, page] of pages) await draftPageClient(page).previewBlock("x = 1", selection);
    expect(calls).toEqual([
      ["preview block", { collection: "offerings", slug: "o", page: "l" }, "x = 1", selection],
      ["preview block", { collection: "sites", slug: "s", page: "p" }, "x = 1", selection],
    ]);
  });
});

describe("the hash of a text", () => {
  it("is the one the server makes", async () => {
    for (const source of ["", "# Page\n", "Привет, “мир” 🙂\r\n"]) expect(await sourceHashInBrowser(source)).toBe(hashPublishedMdxSource(source));
  });
  it("is missing on plain http, where browsers don't have it", async () => {
    vi.stubGlobal("crypto", {});
    expect(await sourceHashInBrowser("# Page")).toBeUndefined();
    vi.stubGlobal("crypto", undefined);
    expect(await sourceHashInBrowser("# Page")).toBeUndefined();
  });
});

describe("saving", () => {
  const editor = { text: "# Mine", builtOn: { source: "# Page", publishedHash: "now" } };
  const seen: SeenTexts = { sourceHash: hashPublishedMdxSource("# Page"), publishedHash: "now" };
  const changed: DraftMutationResult = { ok: false, error: "Saved in another tab.", changed: true };
  /** Saves with these answers from the server and from the author; `log` has what either was asked. */
  async function save(answers: DraftMutationResult[], yes = false) {
    const log: unknown[] = [];
    const result = await saveEditorText(
      editor,
      async (...args) => {
        log.push(args);
        return answers.shift()!;
      },
      (question) => {
        log.push(question);
        return yes;
      }
    );
    return { result, log };
  }

  it("says what the text builds on, and asks nothing when that is what the server has", async () => {
    for (const answer of [{ ok: true }, { ok: false, error: "Too long." }] satisfies DraftMutationResult[]) {
      expect(await save([answer])).toEqual({ result: answer, log: [["# Mine", seen]] });
    }
  });
  it("asks before it replaces another text, and keeps both without a yes", async () => {
    const { result, log } = await save([changed]);
    expect(log).toEqual([["# Mine", seen], "Saved in another tab.\n\nSave the text of this editor in its place?"]);
    expect(result).toEqual({ ok: false, error: "Not saved. Saved in another tab. Your text is still here. To compare, open this page in another tab." });
  });
  it("after a yes it sends the text again, to replace whatever is there, and asks no more", async () => {
    for (const second of [{ ok: true }, { ok: false, error: "No space." }, changed] satisfies DraftMutationResult[]) {
      const { result, log } = await save([changed, second], true);
      expect(result).toEqual(second);
      expect(log).toHaveLength(3);
      expect(log[2]).toEqual(["# Mine"]);
    }
  });
  it("without a hash it doesn't say what the text builds on", async () => {
    vi.stubGlobal("crypto", {});
    expect((await save([{ ok: true }])).log).toEqual([["# Mine", undefined]]);
  });
  it("fails when the server gives no answer, the second time too", async () => {
    const offline = async () => Promise.reject(new Error("Failed to fetch"));
    await expect(saveEditorText(editor, offline, () => true)).rejects.toThrow("Failed to fetch");
    let first = true;
    const once = async () => (first ? ((first = false), changed) : offline());
    await expect(saveEditorText(editor, once, () => true)).rejects.toThrow("Failed to fetch");
  });
});
