import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The content check of a draft before it is published (lib/drafts/publish-check.ts), through the
 * admin's publish actions on a temp project, like tests/content-check.spec.ts.
 */
const state = vi.hoisted(() => ({ renderError: null as Error | null }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "owner@example.com" }));
vi.mock("@/lib/admin-auth", () => ({
  canAdminMutateOffering: () => true,
  canAdminPublishOffering: () => true,
  canAdminMutateSite: () => true,
  canAdminPublishSite: () => true,
}));
// On the server, client components can't be called: here they throw as Next.js makes them do there.
vi.mock("next/link", () => ({ default: () => { throw new Error("Attempted to call the default export of link.js from the server"); } }));
vi.mock("@/components/mdx/ArticleTopics", () => ({ ArticleTopics: () => { throw new Error("Attempted to call ArticleTopics() from the server"); } }));
vi.mock("react-dom/server", async (orig) => {
  const real = await orig<typeof import("react-dom/server")>();
  return {
    ...real,
    renderToString: (...args: Parameters<typeof real.renderToString>) => {
      if (state.renderError) throw state.renderError;
      return real.renderToString(...args);
    },
  };
});

import { publishLessonDraftLocally, saveLessonDraftAction } from "@/lib/draft-lesson-actions";
import { publishSitePageDraftLocally, saveSitePageDraftAction } from "@/lib/draft-site-actions";
import { resetDraftRepositorySingleton } from "@/lib/drafts";
import { checkLessonDraft } from "@/lib/drafts/publish-check";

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
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "publish-check-")));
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
  state.renderError = null;
  resetDraftRepositorySingleton();
  cwd.mockRestore();
  vi.unstubAllEnvs();
  fs.rmSync(project, { recursive: true, force: true });
});

/** Save a draft (never checked), then publish it. */
async function publishLesson(source: string) {
  expect(await saveLessonDraftAction("course", "intro", source)).toEqual({ ok: true });
  return publishLessonDraftLocally("course", "intro");
}
async function publishPage(source: string) {
  expect(await saveSitePageDraftAction("blog", "about", source)).toEqual({ ok: true });
  return publishSitePageDraftLocally("blog", "about");
}
const errorOf = (r: Awaited<ReturnType<typeof publishLesson>>) => (r.ok ? "" : r.error);

describe("publishing a draft runs the content check on it", () => {
  it("a good lesson and a good page are published", async () => {
    const lesson = '# First steps\n\n<Callout type="tip">Note</Callout>\n\n```selftest\nquestions:\n  - question: Two plus two?\n    choices: [Three, Four]\n    answer: Four\n```\n\n<Quiz question="Two plus two?" choices=\'["Three","Four"]\' answer="1" />\n';
    expect(await publishLesson(lesson)).toEqual({ ok: true });
    expect(read(LESSON)).toBe(lesson);
    const page = "About us.\n\n````active-md\n```calc\ninput x = 2\n```\n\n:value[x]\n````\n\n<NotifyMe />\n\n<ContactForm />\n";
    expect(await publishPage(page)).toEqual({ ok: true });
    expect(read(PAGE)).toBe(page);
  });

  it("broken MDX: names the page, the line and what to do; nothing is written", async () => {
    const error = errorOf(await publishLesson('# First steps\n\nText\n\n<Callout type="tip">\nnever closed\n'));
    expect(error).toMatch(/^Nothing was published: the content check found a mistake in "First steps" \(module-1\/intro\.mdx\)\. Your draft is kept\./);
    expect(error).toMatch(/\n• Line 5: MDX does not compile: .*closing tag for `<Callout>`.* To fix it: /);
    expect(error).not.toContain("next-mdx-remote");
    expect(read(LESSON)).toBe("# First steps\n\nHello\n");
    // The draft is still there: corrected, it publishes.
    expect(await publishLesson("# First steps\n\nText\n")).toEqual({ ok: true });
  });

  it("a calculator, an ActiveMD quiz and an unknown tag on a site page, each with its line", async () => {
    const error = errorOf(await publishPage("Hi\n\n````active-md\n```calc\ny = rate * 2\n```\n:::question{type=number}\n:answer[4]\n:::\n\n::quiz-submit\n````\n\n<NoSuchThing />\n"));
    expect(error).toContain('found 3 mistakes in "About us" (pages/about.mdx)');
    expect(error).toMatch(/unknown name "rate" \(page line 5\)/);
    expect(error).toMatch(/ActiveMD quizzes .* \(page line 7\)/);
    expect(error).toContain("<NoSuchThing> at line 14 is not a component this page can use. To fix it: check its spelling");
    expect(read(PAGE)).toBe("About.\n");
  });

  it("a site's article index, whose search and cards are client components, is checked in full", async () => {
    const page = '<ArticleTopics />\n\n## Start\n\n<ArticleRow page="index" />\n';
    expect(await publishPage(page)).toEqual({ ok: true });
  });

  it("calculator IDs work in lessons and on site pages; the same one twice is a mistake with both lines", async () => {
    const block = '````active-md scenario="mine"\n```calc\ninput x = 1\n```\n:value[x]\n````\n';
    for (const publish of [publishLesson, publishPage]) {
      const error = errorOf(await publish(`${block}\n${block}`));
      expect(error).toContain('• active-md block at line 8: scenario must be unique on a page; "mine" is already used at line 1; give the newer calculator another name');
      expect(error).toContain("found a mistake in");
      expect(await publish(block)).toEqual({ ok: true });
    }
  });

  it("an ID that the live note on the same page has too is named with both lines", async () => {
    const block = '````active-md scenario="mine"\n```calc\ninput x = 1\n```\n:value[x]\n````\n';
    put("repo/content/offerings/course/module-1/live.mdx", `Before class\n\n${block}`);
    const said = 'calculator at line 3: scenario must be unique on a page; "mine" is already used at line 3 of module-1/live.mdx, the live-session note this page shows; give the newer calculator another name';
    expect(errorOf(await publishLesson(`Hello\n\n${block}`))).toContain(`• ${said}`);
    expect(read(LESSON)).toBe("# First steps\n\nHello\n");
    // When publishing makes a commit, the repository may hold a corrected note already.
    const check = (over: object) => checkLessonDraft({ offeringSlug: "course", title: "T", file: "module-1/intro.mdx", source: `Hello\n\n${block}`, contentMayBeOlder: true, ...over });
    expect(await check({})).toMatchObject({ error: null, warnings: expect.stringContaining(said) });
    // The note is on the first page a reader has: here the second one, while the first is a draft.
    const lessons = (first: string) => put("repo/content/offerings/course/offering.yaml", `title: Course\nformat: course\nmodules:\n  - slug: module-1\n    title: One\n    lessons:\n      - slug: start\n        title: Start\n${first}      - slug: intro\n        title: First steps\n`);
    lessons("        draft: true\n");
    expect((await check({})).warnings).toContain(said);
    lessons("");
    expect(await check({})).toMatchObject({ error: null, warnings: null });
    expect((await check({ file: "module-1/start.mdx" })).warnings).toContain(said);
    // Another ID, or a mistake in the note itself, isn't this page's.
    put("repo/content/offerings/course/module-1/live.mdx", `${block.replace("mine", "other")}\n<Oops`);
    expect(await check({ file: "module-1/start.mdx" })).toMatchObject({ error: null, warnings: null });
  });

  it("warnings don't block and are shown", async () => {
    const r = await publishLesson("We cover <Term>ETF</Term> later.\n");
    expect(r).toEqual({ ok: true, warnings: 'The content check noticed in "First steps" (module-1/intro.mdx):\n• <Term>ETF</Term> is not in glossary.yaml (shown as plain text)' });
    expect(read(LESSON)).toContain("ETF");
  });

  it("an address the next build would leave out is a warning: site.yaml can't be corrected in the draft", async () => {
    put("repo/content/sites/blog/site.yaml", "title: Blog\nvisibility: public\nnavigation: []\nmount: main/blog\nredirects: {old: main/about}\n");
    put("repo/content/sites/main/site.yaml", "title: Main\nvisibility: public\ndraft: true\nnavigation: []\n");
    put("repo/content/sites/main/pages/index.mdx", "Main.\n");
    const result = await publishPage("New text.\n");
    expect(result).toMatchObject({ ok: true, warnings: expect.stringContaining('in the site.yaml of site "blog": mount: not published at /s/main/blog, because the home page of site "main"') });
    expect(result).toMatchObject({ warnings: expect.stringContaining("redirects: old doesn't redirect to main/about") });
    expect(read(PAGE)).toBe("New text.\n");
  });

  it("a page that can't be rendered on the server is still published, with a note", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.renderError = new Error("Element type is invalid: expected a string or a class/function but got: object.");
    const r = await publishPage("About us.\n");
    expect(r).toEqual({ ok: true, warnings: expect.stringContaining("the page could not be rendered here") });
    // Mistakes found without rendering still count.
    expect(errorOf(await publishPage("Oops {\n"))).toMatch(/MDX does not compile/);
    vi.mocked(console.error).mockRestore();
  });
});

describe("files the page uses, when publishing makes a commit (this build's content may be older)", () => {
  const source = '<VideoPlayer assetId="new" />\n\n<ActiveDocument source="../assets/new.md" />\n';
  const check = (text: string, contentMayBeOlder: boolean) =>
    checkLessonDraft({ offeringSlug: "course", title: "First steps", file: "module-1/intro.mdx", source: text, contentMayBeOlder });

  it("a missing video row or calculator file is a warning there, an error on this server's own files", async () => {
    const commit = await check(source, true);
    expect(commit.error).toBeNull();
    expect(commit.warnings).toMatch(/could not load the file.*\n(.*\n)*.*the next deploy brings it/);
    const local = await check(source, false);
    expect(local.error).toMatch(/at line 3: could not load the file .* To fix it: check the name in source/);
    expect((await check('<VideoPlayer assetId="new" />\n', false)).error).toMatch(/Unknown video new/);
    expect((await check('<VideoPlayer assetId="new" />\n', true)).warnings).toMatch(/Unknown video new/);
  });

  it("a calculator file over the size limit too: the repository may hold a smaller one", async () => {
    put("repo/content/offerings/course/assets/big.md", "x".repeat(128 * 1024 + 1));
    const big = '<ActiveDocument source="../assets/big.md" />\n';
    const commit = await check(big, true);
    expect(commit.error).toBeNull();
    expect(commit.warnings).toMatch(/could not load the file \(.* at most 128 KiB\)\. To fix it: make the file smaller.*\n.*the next deploy brings it/);
    expect((await check(big, false)).error).toMatch(/at most 128 KiB/);
  });

  it("the page's own mistakes are errors either way", async () => {
    for (const own of ['<ActiveDocument source="new.md" />\n', '<VideoPlayer provider="youtube" videoId="short" />\n', "```selftest\nquestions: []\n```\n"]) {
      expect((await check(own, true)).error).toMatch(/^Nothing was published/);
    }
  });

  it("a broken videos.yaml doesn't make its videos the page's mistake", async () => {
    put("repo/content/offerings/course/videos.yaml", "intro: { provider: nope }\n");
    const r = await check('<VideoPlayer assetId="intro" />\n', false);
    expect(r.error).toBeNull();
    expect(r.warnings).toMatch(/Unknown video intro/);
  });
});
