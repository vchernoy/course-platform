import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PluggableList } from "unified";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The summary an owner sees before publishing a draft (lib/drafts/publish-summary.ts), through the
 * admin's server actions on a temp project, like tests/publish-check.spec.ts.
 */
const state = vi.hoisted(() => ({ email: "owner@example.com", breakCheck: false }));
const { isOwner, canEdit } = vi.hoisted(() => ({
  isOwner: (email: string) => Boolean(email?.startsWith("owner")),
  canEdit: (email: string) => /^(?:owner|editor)/.test(email ?? ""),
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/admin-auth", () => ({
  canAdminMutateOffering: canEdit,
  canAdminPublishOffering: isOwner,
  canAdminMutateSite: canEdit,
  canAdminPublishSite: isOwner,
}));
vi.mock("@/lib/drafts/publish-check", async (orig) => {
  const real = await orig<typeof import("@/lib/drafts/publish-check")>();
  return {
    ...real,
    checkLessonDraft: async (...args: Parameters<typeof real.checkLessonDraft>) => {
      if (state.breakCheck) throw new Error("no memory");
      return real.checkLessonDraft(...args);
    },
  };
});

import { PublishSummaryView } from "@/components/admin/PublishDialog";
import { discardLessonDraftAction, publishLessonDraftLocally, saveLessonDraftAction, summarizeLessonDraftAction } from "@/lib/draft-lesson-actions";
import { discardSitePageDraftAction, publishSitePageDraftLocally, saveSitePageDraftAction, summarizeSitePageDraftAction } from "@/lib/draft-site-actions";
import { createDraftRepository, hashPublishedMdxSource, resetDraftRepositorySingleton } from "@/lib/drafts";
import { calculatorChanges, lineChanges, type PublishSummary } from "@/lib/drafts/publish-summary";
import { lessonRemarkPlugins } from "@/lib/mdx-lesson-compile";
import { siteRemarkPlugins } from "@/lib/mdx-site-compile";

let project: string;
let cwd: { mockRestore: () => void };

const put = (rel: string, body: string) => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
};
const LESSON = "repo/content/offerings/course/module-1/intro.mdx";
const PAGE = "repo/content/sites/blog/pages/about.mdx";
const read = (rel: string) => fs.readFileSync(path.join(project, rel), "utf8");

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "publish-summary-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("DRAFT_BACKEND", "local");
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
  put("repo/content/offerings/course/offering.yaml", "title: Course\nformat: course\nmodules:\n  - slug: module-1\n    title: One\n    lessons:\n      - slug: intro\n        title: First steps\n");
  put(LESSON, "# First steps\n\nHello\n");
  put("repo/content/sites/blog/site.yaml", "title: Blog\nvisibility: public\nnavigation:\n  - title: Home\n    page: index\n  - title: About us\n    page: about\n");
  put("repo/content/sites/blog/pages/index.mdx", "Welcome.\n");
  put(PAGE, "About.\n");
});

afterEach(() => {
  Object.assign(state, { email: "owner@example.com", breakCheck: false });
  resetDraftRepositorySingleton();
  cwd.mockRestore();
  vi.unstubAllEnvs();
  fs.rmSync(project, { recursive: true, force: true });
});

const block = (input: string, meta = "") => `\`\`\`\`active-md${meta}\n\`\`\`calc\ninput ${input} = 1\ndouble = ${input} * 2\n\`\`\`\n\nTwice: :value[double]\n\`\`\`\`\n`;

async function saveAs(email: string, source: string) {
  const me = state.email;
  state.email = email;
  expect(await saveLessonDraftAction("course", "intro", source)).toEqual({ ok: true });
  state.email = me;
}
async function lessonSummary(author?: string, seen?: string): Promise<PublishSummary> {
  const r = await summarizeLessonDraftAction("course", "intro", author, seen);
  if (!r.ok) throw new Error(r.error);
  return r.summary;
}
const publishShown = (s: PublishSummary, author?: string) => publishLessonDraftLocally("course", "intro", author, s.sourceHash, s.publishedHash);

describe("the summary of a draft", () => {
  it("names the file, the lines, the calculators and what the check found, and writes nothing", async () => {
    await saveAs("owner@example.com", `# First steps\n\nHello again\n\n## Try it\n\n${block("x")}\n<Term>ETF</Term>\n`);
    const s = await lessonSummary();
    expect(s).toMatchObject({
      title: "First steps",
      file: "content/offerings/course/module-1/intro.mdx",
      repo: null,
      calculators: [{ change: "added", name: "Try it", line: 7 }],
      check: { errors: [], warnings: ["<Term>ETF</Term> is not in glossary.yaml (shown as plain text)"] },
    });
    expect(s.lines).toEqual({ added: 14, removed: 1 });
    expect(read(LESSON)).toBe("# First steps\n\nHello\n");

    const html = renderToStaticMarkup(createElement(PublishSummaryView, { summary: s }));
    expect(html).toContain("14 lines added, 1 removed.");
    expect(html).toContain("Added: Try it (line 7)");
    expect(html).toContain("don’t stop publishing");
    expect(await publishShown(s)).toMatchObject({ ok: true });
    expect(read(LESSON)).toContain("Hello again");
  });

  it("mistakes that stop the publish are listed; so it is for a site page", async () => {
    await saveSitePageDraftAction("blog", "about", "About us.\n\n<NoSuchThing />\n");
    const r = await summarizeSitePageDraftAction("blog", "about");
    expect(r).toMatchObject({ ok: true, summary: { title: "About us", file: "content/sites/blog/pages/about.mdx", check: { errors: [expect.stringContaining("<NoSuchThing> at line 3")] } } });
    expect(await publishSitePageDraftLocally("blog", "about")).toMatchObject({ ok: false });
  });

  it("a check that can't run leaves the rest of the summary, and publishing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.breakCheck = true;
    await saveAs("owner@example.com", "Hello\n");
    const s = await lessonSummary();
    expect(s.check).toBeNull();
    expect(s.lines).toEqual({ added: 0, removed: 2 });
    expect(renderToStaticMarkup(createElement(PublishSummaryView, { summary: s }))).toContain("could not run");
    expect(await publishShown(s)).toMatchObject({ ok: true });
    vi.mocked(console.error).mockRestore();
  });

  it("is refused where publishing is: no draft, a stale draft, not an owner", async () => {
    expect(await summarizeLessonDraftAction("course", "intro")).toEqual({ ok: false, error: "No draft to publish." });
    await saveAs("owner@example.com", "Hello\n");
    put(LESSON, "Changed on disk\n");
    expect(await summarizeLessonDraftAction("course", "intro")).toMatchObject({ ok: false, error: expect.stringContaining("Published file changed") });
    expect(await summarizeLessonDraftAction("course", "intro", "stranger@example.com")).toMatchObject({ ok: false, error: "That person can't edit drafts here." });
    state.email = "editor@example.com";
    const refused = { ok: false, error: expect.stringContaining("can’t publish this page now") };
    expect(await summarizeLessonDraftAction("course", "intro")).toEqual(refused);
    expect(await summarizeSitePageDraftAction("blog", "about")).toEqual(refused);
  });

  it("someone who lost their rights, or was signed out, gets an answer that leaves the editor in place, and nothing changes", async () => {
    await saveAs("owner@example.com", "Hello\n");
    await saveSitePageDraftAction("blog", "about", "About us.\n");
    const drafts = () => fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, fs.readFileSync(path.join(e.parentPath, e.name), "utf8")]);
    const before = drafts();
    // An editor may save but not publish; the others may do neither.
    for (const [email, mayEdit] of [["editor@example.com", true], ["stranger@example.com", false], [undefined, false]] as const) {
      state.email = email as string;
      const publishing = [publishLessonDraftLocally("course", "intro", "owner@example.com"), publishSitePageDraftLocally("blog", "about", "owner@example.com"), summarizeLessonDraftAction("course", "intro"), summarizeSitePageDraftAction("blog", "about")];
      for (const r of await Promise.all(publishing)) expect(r).toEqual({ ok: false, error: expect.stringMatching(/can’t publish this page now.*signed in.*Nothing was published\.$/) });
      if (mayEdit) continue;
      const editing = [saveLessonDraftAction("course", "intro", "Mine\n"), saveSitePageDraftAction("blog", "about", "Mine\n"), discardLessonDraftAction("course", "intro"), discardSitePageDraftAction("blog", "about")];
      for (const r of await Promise.all(editing)) expect(r).toEqual({ ok: false, error: expect.stringMatching(/can’t edit this page now.*your text is still in the editor\.$/) });
      // Not even whether the page exists.
      expect(await saveLessonDraftAction("course", "absent", "Mine\n")).toEqual(await saveLessonDraftAction("course", "intro", "Mine\n"));
    }
    expect(drafts()).toEqual(before);
  });
});

describe("only what the summary showed is published", () => {
  it("not a draft saved again after it", async () => {
    await saveAs("owner@example.com", "One\n");
    const old = await lessonSummary();
    await saveAs("owner@example.com", "Two\n");
    expect(await publishShown(old)).toMatchObject({ ok: false, changed: true, error: expect.stringContaining("saved again") });
    expect(read(LESSON)).toBe("# First steps\n\nHello\n");
    expect(await publishShown(await lessonSummary())).toEqual({ ok: true });
    expect(read(LESSON)).toBe("Two\n");
  });

  it("not over a published file that changed after it, on a site page too", async () => {
    await saveSitePageDraftAction("blog", "about", "About us.\n");
    const r = await summarizeSitePageDraftAction("blog", "about");
    if (!r.ok) throw new Error(r.error);
    put(PAGE, "Someone else.\n");
    const { sourceHash, publishedHash } = r.summary;
    expect(await publishSitePageDraftLocally("blog", "about", undefined, sourceHash, publishedHash)).toMatchObject({
      ok: false,
      changed: true,
      error: expect.stringContaining("published file changed"),
    });
    expect(read(PAGE)).toBe("Someone else.\n");
  });

  it("the owner's own draft, saved again in another tab: the new text comes with the summary", async () => {
    await saveAs("owner@example.com", "First tab\n");
    const onPage = (await lessonSummary()).sourceHash;
    expect(await lessonSummary(undefined, onPage)).not.toHaveProperty("source");
    await saveAs("owner@example.com", "Other tab\n");
    expect((await lessonSummary(undefined, onPage)).source).toBe("Other tab\n");
    await saveSitePageDraftAction("blog", "about", "First tab\n");
    await saveSitePageDraftAction("blog", "about", "Other tab\n");
    expect(await summarizeSitePageDraftAction("blog", "about", undefined, onPage)).toMatchObject({ ok: true, summary: { source: "Other tab\n" } });
  });

  it("another admin's draft: needs a text the owner saw, and the new text comes with the summary", async () => {
    await saveAs("editor@example.com", "By the editor\n");
    const onPage = (await lessonSummary("editor@example.com")).sourceHash;
    expect(await lessonSummary("editor@example.com", onPage)).not.toHaveProperty("source");
    await saveAs("editor@example.com", "Second thoughts\n");
    expect(await publishLessonDraftLocally("course", "intro", "editor@example.com")).toMatchObject({ ok: false, changed: true });
    expect(await publishLessonDraftLocally("course", "intro", "editor@example.com", onPage)).toMatchObject({ ok: false, changed: true });
    const s = await lessonSummary("editor@example.com", onPage);
    expect(s.source).toBe("Second thoughts\n");
    expect(renderToStaticMarkup(createElement(PublishSummaryView, { summary: s }))).toContain("Second thoughts");
    expect(await publishShown(s, "editor@example.com")).toEqual({ ok: true });
    expect(read(LESSON)).toBe("Second thoughts\n");
  });
});

describe("lineChanges", () => {
  it("counts as a diff does", () => {
    expect(lineChanges("a\nb\nc\n", "a\nb\nc\n")).toEqual({ added: 0, removed: 0 });
    expect(lineChanges("a\nb\nc\n", "a\nx\nc\nd\n")).toEqual({ added: 2, removed: 1 });
    expect(lineChanges("", "a\nb")).toEqual({ added: 2, removed: 0 });
    expect(lineChanges("a\nb\n", "")).toEqual({ added: 0, removed: 2 });
    // The editor's textarea has no Windows line breaks.
    expect(lineChanges("a\r\nb\r\n", "a\nb")).toEqual({ added: 0, removed: 0 });
  });

  it("agrees with the longest common subsequence", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 300; i++) {
      const text = () => Array.from({ length: 1 + next(9) }, () => "abc"[next(3)]!);
      const [a, b] = [text(), text()];
      const lcs = a.map(() => b.map(() => 0));
      for (let x = 0; x < a.length; x++) {
        for (let y = 0; y < b.length; y++) {
          lcs[x]![y] = a[x] === b[y] ? (lcs[x - 1]?.[y - 1] ?? 0) + 1 : Math.max(lcs[x - 1]?.[y] ?? 0, lcs[x]![y - 1] ?? 0);
        }
      }
      const common = lcs[a.length - 1]![b.length - 1]!;
      expect(lineChanges(a.join("\n"), b.join("\n"))).toEqual({ added: b.length - common, removed: a.length - common });
    }
  });

  it("gives up on texts with nothing in common, and says so", () => {
    const text = (c: string) => Array.from({ length: 4000 }, (_, i) => `${c}${i}`).join("\n");
    expect(lineChanges(text("a"), text("b"))).toEqual({ added: 4000, removed: 4000, atMost: true });
  });
});

describe("calculatorChanges", () => {
  const lesson = [...lessonRemarkPlugins()] as PluggableList;
  const site = [...siteRemarkPlugins()] as PluggableList;

  it("moving one is no change; an edited one is changed; others are added and removed", () => {
    const before = `## Fees\n\n${block("fee")}\n## Growth\n\n${block("growth")}`;
    expect(calculatorChanges(before, `## Growth\n\n${block("growth")}\n## Fees\n\n${block("fee")}`, lesson)).toEqual([]);
    expect(calculatorChanges(before.replaceAll("\n", "\r\n"), before, lesson)).toEqual([]);
    expect(calculatorChanges(before, before.replace("fee = 1", "fee = 3"), lesson)).toEqual([{ change: "changed", name: "Fees", line: 3 }]);
    const other = "````active-md\n```calc\ninput rate = 5\n```\n:edit[Rate]{input=rate}\n````\n";
    expect(calculatorChanges(before, `Text\n\n${block("growth")}\n${other}`, lesson)).toEqual([
      { change: "added", name: "Calculator", line: 12 },
      { change: "removed", name: "Fees", line: 3 },
    ]);
  });

  it("a scenario or a file is its own name", () => {
    const named = (value: string) => `## Any\n\n\`\`\`\`active-md scenario="mine"\n${value}\n\`\`\`\`\n`;
    expect(calculatorChanges(named("One"), named("Quite another"), site)).toEqual([{ change: "changed", name: "mine", line: 3 }]);
    const file = (attrs: string) => `<ActiveDocument source="../assets/${attrs} />\n`;
    expect(calculatorChanges(file('a.md"'), file('a.md" data="x"'), site)).toEqual([{ change: "changed", name: "a.md", line: 1 }]);
    expect(calculatorChanges(file('a.md"'), file('b.md"'), site)).toEqual([
      { change: "added", name: "b.md", line: 1 },
      { change: "removed", name: "a.md", line: 1 },
    ]);
  });

  it("one file on a page twice: each is told by its ID", () => {
    const file = (id: string, extra = "") => `<ActiveDocument source="../assets/a.md"${id && ` scenario="${id}"`}${extra} />\n`;
    const two = `${file("first")}\n${file("second")}`;
    expect(calculatorChanges(two, `${file("second")}\n${file("first")}`, site)).toEqual([]);
    // The first one goes and the second is edited: not the other way round.
    expect(calculatorChanges(two, file("second", ' data="x"'), site)).toEqual([
      { change: "changed", name: "a.md, second", line: 1 },
      { change: "removed", name: "a.md, first", line: 1 },
    ]);
    // Another ID is another calculator: saved values don't follow. A first ID isn't.
    expect(calculatorChanges(file("first"), file("third"), site)).toEqual([
      { change: "added", name: "a.md, third", line: 1 },
      { change: "removed", name: "a.md, first", line: 1 },
    ]);
    expect(calculatorChanges(file(""), file("first"), site)).toEqual([{ change: "changed", name: "a.md, first", line: 1 }]);
    // The same ID with another file keeps the saved values, so it is the same calculator.
    expect(calculatorChanges(file("first"), file("first").replace("a.md", "b.md"), site)).toEqual([{ change: "changed", name: "b.md, first", line: 1 }]);
  });

  it("can't be told from a text with a syntax error", () => {
    expect(calculatorChanges("Fine\n", "Oops {\n", lesson)).toBeNull();
  });
});

describe("saving asks before it drops a text its author hasn't seen", () => {
  const seen = (source: string, published: string | null) => ({ sourceHash: hashPublishedMdxSource(source), publishedHash: published === null ? null : hashPublishedMdxSource(published) });
  const PUBLISHED = "# First steps\n\nHello\n";
  const save = (source: string, s?: ReturnType<typeof seen>) => saveLessonDraftAction("course", "intro", source, s);
  const draft = async () => (await createDraftRepository().getDraft({ kind: "offeringLesson", parentSlug: "course", pageOrLessonSlug: "intro" }, state.email))!;
  const elsewhere = { ok: false, changed: true, error: expect.stringContaining("newer saved draft") };

  it("a first draft and the ones after it are saved, and keep the first base hash", async () => {
    expect(await save("One\n", seen(PUBLISHED, PUBLISHED))).toEqual({ ok: true });
    expect(await save("Two\n", seen("One\n", PUBLISHED))).toEqual({ ok: true });
    put(LESSON, "Changed on disk\n");
    expect(await save("Three\n", seen("Two\n", PUBLISHED))).toEqual({ ok: true });
    expect(await draft()).toMatchObject({ source: "Three\n", baseHash: hashPublishedMdxSource(PUBLISHED) });
  });

  it("not over a draft saved in another tab, unless it is the same text or the author agreed", async () => {
    await save("Other tab\n");
    expect(await save("Mine\n", seen(PUBLISHED, PUBLISHED))).toMatchObject(elsewhere);
    expect((await draft()).source).toBe("Other tab\n");
    expect(await save("Other tab\n", seen(PUBLISHED, PUBLISHED))).toEqual({ ok: true });
    expect(await save("Mine\n")).toEqual({ ok: true });
    expect((await draft()).source).toBe("Mine\n");
    await saveSitePageDraftAction("blog", "about", "Other tab\n");
    expect(await saveSitePageDraftAction("blog", "about", "Mine\n", seen("About.\n", "About.\n"))).toMatchObject(elsewhere);
  });

  it("not as a new draft of a published version the text doesn't build on", async () => {
    put(LESSON, "Someone else's\n");
    const refused = { ok: false, changed: true, error: expect.stringContaining("published text of this page changed") };
    expect(await save("Mine\n", seen(PUBLISHED, PUBLISHED))).toMatchObject(refused);
    expect(await save("Mine\n", seen("My old draft\n", null))).toMatchObject(refused);
    // Text typed after the author's own publish: it builds on the draft that is now published ...
    expect(await save("Mine\n", seen("Someone else's\n", PUBLISHED))).toEqual({ ok: true });
    await discardLessonDraftAction("course", "intro");
    // ... or, published as a commit, on the published file this build still has.
    expect(await save("Mine\n", seen("My draft\n", "Someone else's\n"))).toEqual({ ok: true });
    expect((await draft()).baseHash).toBe(hashPublishedMdxSource("Someone else's\n"));
  });
});
