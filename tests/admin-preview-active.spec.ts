/**
 * The server's half of the calculator preview as you type (lib/admin-preview-active.ts), on two
 * customers with real files: for the people the preview of the whole page is for, the same calculator.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ email: undefined as string | undefined }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));

import { NextRequest } from "next/server";
import { POST } from "../app/api/admin-active-preview/route";
import { askActiveBlock, type ActiveBlockPage } from "../lib/active-block-preview";
import { previewActiveBlock } from "../lib/admin-preview-active";
import { previewLessonMdxAction } from "../lib/admin-preview-lesson-action";
import { previewSiteMdxAction } from "../lib/admin-preview-site-action";
import type { ActiveSelection } from "../lib/mdx-active-blocks";
import { renderPublicBundle, renderSiteDataset } from "../lib/site-dataset";

const SITE: ActiveBlockPage = { collection: "sites", slug: "blog", page: "index" };
const COURSE: ActiveBlockPage = { collection: "offerings", slug: "course", page: "lesson" };
const market: ActiveSelection = { kind: "data", name: "market" };
const tax: ActiveSelection = { kind: "shared", name: "tax" };
const DATA_BLOCK = "```calc\ninput n = 2\ntotal = n * market.price\n```\n\n:edit[N]{input=n} :value[total]";
const SHARED_BLOCK = "```calc\ninput n = 2\ntotal = rules.cost(n)\n```\n\n:edit[N]{input=n} :value[total]";

let root: string;
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
/** Every file with its size and time of change. */
const files = () =>
  fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
    const stat = fs.statSync(path.join(e.parentPath, e.name));
    return [path.join(e.parentPath, e.name), stat.size, stat.mtimeMs];
  });
const admins = (rows: [email: string, role: string, scope: string][]) =>
  `admins:\n${rows.map(([email, role, scope]) => `  - email: ${email}\n    assignments:\n      - role: ${role}\n        scope: ${scope}\n`).join("")}`;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-block-")));
  write("config/sources.yaml", "customers:\n  - id: a\n    sources:\n      - dir: first\n  - id: b\n    sources:\n      - dir: other\n");
  write("first/config/admins.yaml", admins([
    ["owner@example.com", "owner", "{ type: platform }"],
    ["site-viewer@example.com", "viewer", "{ type: site, slug: blog }"],
    ["course-viewer@example.com", "viewer", "{ type: offering, slug: course }"],
    ["news-editor@example.com", "editor", "{ type: site, slug: news }"],
  ]));
  write("other/config/admins.yaml", admins([["neighbour@example.com", "owner", "{ type: platform }"]]));
  for (const [dir, slug, price] of [["first", "blog", 17], ["first", "news", 25], ["other", "shop", 99]] as const) {
    write(`${dir}/content/sites/${slug}/site.yaml`, `title: ${slug}\nnavigation: []\n`);
    write(`${dir}/content/sites/${slug}/pages/index.mdx`, "Hi\n");
    write(`${dir}/content/sites/${slug}/public-data/market.json`, `{"price":${price}}`);
  }
  for (const slug of ["course", "second"]) {
    write(`first/content/offerings/${slug}/offering.yaml`, `title: ${slug}\nformat: course\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: lesson\n        title: L\n`);
    write(`first/content/offerings/${slug}/m/lesson.mdx`, "Hi\n");
  }
  const modules = [{ name: "rates", kind: "value" }, { name: "rules", kind: "calc" }];
  write("first/content/public-modules/tax/manifest.json", JSON.stringify({ sites: ["blog"], offerings: ["course"], modules }));
  write("first/content/public-modules/tax/rates.json", '{"amount":5}');
  write("first/content/public-modules/tax/rules.calc", "import rates\nfn cost(n) n * rates.amount\nexport {cost}");
  vi.spyOn(process, "cwd").mockReturnValue(root);
  state.email = "owner@example.com";
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const preview = (page: ActiveBlockPage, source: string, selection: ActiveSelection) => previewActiveBlock({ page, source, selection });
/** The preview of the whole page, with only this block on it. */
const fullPreview = ({ collection, slug, page }: ActiveBlockPage, source: string, { kind, name }: ActiveSelection) => {
  const mdx = `Text\n\n\`\`\`\`active-md ${kind}="${name}"\n${source}\n\`\`\`\`\n`;
  return collection === "sites" ? previewSiteMdxAction(slug, page, mdx) : previewLessonMdxAction(slug, page, mdx);
};
/** What it shows for the block: the calculator's HTML, or the text of its error box. */
async function inFullPreview(...block: Parameters<typeof fullPreview>) {
  const result = await fullPreview(...block);
  if (!result.ok) throw new Error(result.error);
  const box = /<aside role="alert" data-content-error="ActiveDocument">([^]*?)<\/aside>/.exec(result.html);
  if (box) return { error: box[1]!.replace(/&(quot|#x27|lt|gt|amp);/g, (_, c: string) => ({ quot: '"', "#x27": "'", lt: "<", gt: ">", amp: "&" })[c]!) };
  return { html: /<div class="active-document">([^]*)<\/div><\/section>/.exec(result.html)![1]! };
}

describe("a calculator with data or shared modules, as you type", () => {
  it("is the calculator of the full preview, or its error", async () => {
    const cases: [ActiveBlockPage, string, ActiveSelection, string][] = [
      [SITE, DATA_BLOCK, market, ">34</output>"],
      [{ ...SITE, slug: "news" }, DATA_BLOCK, market, ">50</output>"],
      [SITE, SHARED_BLOCK, tax, ">10</output>"],
      [COURSE, SHARED_BLOCK, tax, ">10</output>"],
      [SITE, DATA_BLOCK.replace("market.price", "market.absent"), market, "absent"],
      [SITE, DATA_BLOCK.replace("n * market.price", "n *"), market, "incomplete"],
      [COURSE, SHARED_BLOCK.replace("rules.cost(n)", "rules.cost("), tax, "ActiveDocument: 3:"],
      // Local data is for site pages.
      [COURSE, DATA_BLOCK, market, "requires a site page"],
      [SITE, DATA_BLOCK, { kind: "data", name: "absent" }, "public-data/absent.json"],
      [SITE, SHARED_BLOCK, { kind: "shared", name: "absent" }, 'bundle "absent"'],
    ];
    for (const [page, source, selection, expected] of cases) {
      const live = await preview(page, source, selection);
      if ("refused" in live) throw new Error(live.refused);
      const shown = live.ok ? { html: live.html } : { error: live.error };
      expect(shown, `${page.slug} ${selection.name}`).toEqual(await inFullPreview(page, source, selection));
      expect(Object.values(shown)[0]).toContain(expected);
      expect(live.ok).toBe(expected.startsWith(">"));
    }
  });

  it("is refused to whom the full preview is refused, as an answer that leaves the editor in place", async () => {
    // [who, page, may preview]. A viewer may, as in the full preview.
    const people: [string | undefined, ActiveBlockPage, boolean][] = [
      ["owner@example.com", SITE, true],
      ["owner@example.com", COURSE, true],
      ["site-viewer@example.com", SITE, true],
      ["course-viewer@example.com", COURSE, true],
      [undefined, SITE, false],
      [undefined, COURSE, false],
      ["stranger@example.com", SITE, false],
      ["site-viewer@example.com", COURSE, false],
      ["site-viewer@example.com", { ...SITE, slug: "news" }, false],
      ["course-viewer@example.com", SITE, false],
      ["course-viewer@example.com", { ...COURSE, slug: "second" }, false],
      ["news-editor@example.com", SITE, false],
      // Another customer's.
      ["neighbour@example.com", SITE, false],
      ["neighbour@example.com", COURSE, false],
      ["owner@example.com", { ...SITE, slug: "shop" }, false],
      ["owner@example.com", { ...SITE, slug: "../sites/blog" }, false],
    ];
    for (const [email, page, allowed] of people) {
      state.email = email;
      const block = [page, SHARED_BLOCK, tax] as const;
      const [live, full] = await Promise.allSettled([preview(...block), fullPreview(...block)]);
      const label = `${email} ${page.collection} ${page.slug}`;
      expect(full, label).toMatchObject({ status: "fulfilled", value: allowed ? { ok: true } : { ok: false, error: expect.stringContaining("can’t preview") } });
      expect(live, label).toMatchObject({ status: "fulfilled", value: allowed ? { ok: true } : { ok: false, refused: expect.stringContaining("can’t preview") } });
      if (!allowed) expect(JSON.stringify([live, full])).not.toContain("html");
    }
  });

  it("needs a page that exists, as the full preview does", async () => {
    for (const page of [{ ...SITE, page: "absent" }, { ...COURSE, page: "absent" }, { ...COURSE, page: "index" }, { ...SITE, page: "../index" }]) {
      expect(await fullPreview(page, SHARED_BLOCK, tax)).toMatchObject({ ok: false });
      expect(await preview(page, SHARED_BLOCK, tax)).toEqual({ ok: false, refused: "The server doesn’t have this page any more." });
    }
  });

  it("uses only modules that name this site or course, and only this site's data", async () => {
    // "second" and "news" aren't in the bundle's manifest; their owner may edit both.
    for (const page of [{ ...COURSE, slug: "second" }, { ...SITE, slug: "news" }]) {
      const live = await preview(page, SHARED_BLOCK, tax);
      expect(live).toMatchObject({ ok: false, error: expect.stringContaining('Cannot load public module bundle "tax"'), messages: [] });
    }
    for (const kind of ["data", "shared"] as const) {
      for (const name of ["../market", "market.json", "../../news/public-data/market", "/etc/passwd", ""]) {
        const live = await preview(SITE, "Hello", { kind, name });
        expect(live, `${kind} ${name}`).toMatchObject({ ok: false, error: expect.stringMatching(/^Expected a public/) });
        expect(JSON.stringify(live)).not.toContain(root);
      }
    }
  });

  it("keeps the limits on the text and on the HTML", async () => {
    const reads = vi.spyOn(fs, "openSync");
    for (const [page, selection] of [[SITE, market], [COURSE, tax]] as const) {
      const live = await preview(page, "Ж".repeat(64 * 1024 + 1), selection);
      expect(live).toEqual({ ok: false, error: "ActiveDocument must contain at most 128 KiB of Markdown.", messages: [] });
    }
    // Refused before the data is read.
    expect(reads).not.toHaveBeenCalled();
    // Together with the data it's too much, too.
    expect(await preview(SITE, "x".repeat(128 * 1024 - 5), market)).toMatchObject({ ok: false, error: "ActiveDocument and its modules must fit within 128 KiB." });
    expect(reads).toHaveBeenCalled();
    // One long address, repeated by 500 short links.
    const heavy = "[a] ".repeat(500) + `\n\n[a]: https://example.com/${"x".repeat(10_000)}`;
    expect(await preview(SITE, heavy, market)).toMatchObject({ ok: false, error: expect.stringContaining("more than 4 MiB") });
  });

  it("writes no file and leaves the readers' render cache alone", async () => {
    const before = files();
    const cached = [renderSiteDataset("blog", DATA_BLOCK, "market"), renderPublicBundle({ collection: "sites", slug: "blog" }, SHARED_BLOCK, "tax")];
    // More versions than the cache has room for.
    for (let i = 0; i < 210; i++) await preview(SITE, `Version ${i}`, i % 2 ? market : tax);
    expect(renderSiteDataset("blog", DATA_BLOCK, "market")).toBe(cached[0]);
    expect(renderPublicBundle({ collection: "sites", slug: "blog" }, SHARED_BLOCK, "tax")).toBe(cached[1]);
    expect(files()).toEqual(before);
  });
});

describe("the request for it", () => {
  const send = (body: unknown, headers: Record<string, string> = {}) =>
    POST(new NextRequest("https://example.com/api/admin-active-preview", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  const block = { page: SITE, source: DATA_BLOCK, selection: market };

  it("answers the editor, and refuses in words instead of an error page", async () => {
    const res = await send(block, { origin: "https://example.com", "sec-fetch-site": "same-origin" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, html: expect.stringContaining(">34</output>") });
    state.email = undefined;
    const refused = await send(block);
    expect(refused.status).toBe(200);
    expect(await refused.json()).toEqual({ ok: false, refused: expect.stringContaining("signed in") });
  });

  it("only from the site's own pages, as JSON, and not without end", async () => {
    expect((await send(block, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await send(block, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await send(block, { "content-type": "text/plain" })).status).toBe(415);
    expect((await send(block, { "content-length": String(2 * 1024 * 1024) })).status).toBe(413);
    // Whatever size it names, and before anyone is asked who they are.
    const long = { ...block, source: "x".repeat(1024 * 1024) };
    expect((await send(long, { "content-length": "10" })).status).toBe(413);
    state.email = undefined;
    expect((await send(long)).status).toBe(413);
  });

  it("anything else in it is refused, whatever its shape", async () => {
    const odd: unknown[] = ["not json", "null", [], {}, { ...block, page: null }, { ...block, page: { ...SITE, slug: ["blog"] } }, { ...block, page: { ...SITE, slug: { toString: "blog" } } }];
    for (const body of odd) expect(await (await send(body)).json(), JSON.stringify(body)).toMatchObject({ ok: false, refused: expect.any(String) });
    for (const selection of [null, "market", { kind: "data", name: ["market"] }]) expect(await previewActiveBlock({ ...block, selection })).toMatchObject({ ok: false, error: expect.stringMatching(/^Expected a public/) });
  });

  it("is given up when no answer comes, so that the next change can ask", async () => {
    const giveUp = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(giveUp.signal);
    const fetched = vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    vi.stubGlobal("fetch", fetched);
    try {
      const asked = askActiveBlock(SITE, DATA_BLOCK, market);
      expect(timeout).toHaveBeenCalledWith(30_000);
      expect(JSON.parse(String(fetched.mock.calls[0]![1].body))).toEqual(block);
      giveUp.abort(new Error("too long"));
      await expect(asked).rejects.toThrow("too long");
      vi.stubGlobal("fetch", async () => new Response("<html>", { status: 500 }));
      await expect(askActiveBlock(SITE, DATA_BLOCK, market)).rejects.toThrow("HTTP 500");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
