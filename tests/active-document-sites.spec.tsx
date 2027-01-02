import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createInlineActiveDocument } from "../components/mdx/ActiveDocument";
import { LegacyInputsProvider } from "../components/mdx/LegacyInputsProvider";
import { renderToStaticMarkup } from "react-dom/server";
import { readActiveDocument, readSiteActiveDocument } from "../lib/active-document";
import { serializeSiteMdxPreviewHtml } from "../lib/mdx-site-preview-serialize";
import { compileLessonMdxContent } from "../lib/mdx-lesson-compile";
import { serializeLessonMdxPreviewHtml } from "../lib/mdx-lesson-preview-serialize";
import { compileSitePageMdx } from "../lib/mdx-site-compile";

const write = (file: string, value: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};

/** Site with a calculator asset, in a temp project registered through config/sources.yaml. */
function siteProject() {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "active-site-")));
  write(path.join(project, "config/sources.yaml"), "customers:\n  - id: demo\n    sources:\n      - dir: remote\n");
  const site = path.join(project, "remote/content/sites/blog");
  write(path.join(site, "site.yaml"), "title: Blog\nvisibility: public\nnavigation: []\n");
  write(path.join(site, "pages/index.mdx"), "Hi\n");
  write(
    path.join(site, "assets/savings.md"),
    "```calc\ninput years = 10\nfv = 1000 * 1.05 ^ years\n```\n\nYears: :edit{input=years}\n\nValue: :value[fv]{format=fixed:2}\n"
  );
  write(path.join(project, "remote/content/offerings/course/offering.yaml"), "title: Course\n");
  write(path.join(project, "remote/content/offerings/course/assets/lesson.md"), "lesson calc");
  return project;
}

describe("ActiveMD on site pages", () => {
  it("opts out only for explicitly named site calculators and rejects malformed or lesson opt-outs", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    const doc = "```calc\ninput n = 3\n```\n\n:edit{input=n}";
    const fence = (meta: string) => "````active-md " + meta + "\n" + doc + "\n````";
    const opt = 'scenario="temporary" persist="false"';
    try {
      for (const language of ["en", "ru"] as const) {
        for (const persistence of ["false", "opt-in"]) for (const source of [fence(opt.replace("false", persistence)), `<ActiveDocument source="../assets/savings.md" persist="${persistence}" scenario="temporary" />`]) {
          const page = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", source, language, signedOut: true }));
          expect(page).toContain('data-active-memory-only=""');
          expect(page).toContain('data-scenario-id="temporary"');
          expect(page.includes('data-active-opt-in=""')).toBe(persistence === "opt-in");
          expect(page).not.toMatch(/data-active-persist|data-scenario-revision/);
        }
      }
      for (const source of [
        fence('persist="false"'), fence('persist="opt-in"'), fence('scenario="temporary" persist="true"'), fence('persist="false" scenario="temporary"'),
        fence(opt + ' persist="false"'), fence(opt + ' persist="opt-in"'), '<ActiveDocument source="../assets/savings.md" scenario="temporary" persist={false} />',
        '<ActiveDocument source="../assets/savings.md" scenario="temporary" {...{persist:"false"}} />',
        '<ActiveDocumentInline content="hello" scenario="temporary" persist="false" />',
      ]) {
        const page = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", source }));
        expect(page).toContain('data-content-error="ActiveDocument"');
        expect(page).not.toMatch(/data-active-persist|data-active-memory-only|data-active-calc/);
      }
      for (const persistence of ["false", "opt-in"]) for (const source of [fence(opt.replace("false", persistence)), `<ActiveDocument source="../assets/lesson.md" scenario="temporary" persist="${persistence}" />`]) {
        const lesson = renderToStaticMarkup(await compileLessonMdxContent({ offeringSlug: "course", source, videos: {}, resources: {} }));
        expect(lesson).toContain('data-content-error="ActiveDocument"');
        expect(lesson).not.toMatch(/data-active-persist|data-active-memory-only|data-active-calc/);
      }
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("gives a calculator its page's language, for its label and for its own texts", () => {
    type Region = ReactElement<{ "aria-label": string; children: ReactElement<{ language?: string }> }>;
    for (const [language, label] of [["en", "Interactive document"], ["ru", "Интерактивный документ"]] as const) {
      const { props } = createInlineActiveDocument({ collection: "sites", slug: "blog" }, false, language)({ content: "Text" }) as Region;
      expect(props["aria-label"]).toBe(label);
      expect(props.children.props.language).toBe(language);
    }
  });

  it("renders fenced active-md blocks on public pages and in admin preview", async () => {
    const active = "```calc\ninput x = 2\ny = x * 3\n```\n\n:edit{input=x}\n\n:value[y]";
    const source = "Intro\n\n````active-md\n" + active + "\n````\n\n```calc\nexample = 123\n```";
    for (const preview of [false, true]) {
      const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "demo-site", source, preview }));
      expect(html).toContain("Intro");
      expect(html).toContain('data-active-input="x"');
      expect(html).toContain(">6</output>");
      expect(html).toContain("example = 123"); // ordinary calc examples stay inert code
      expect(html).toContain(preview ? "Interactive document preview" : "Interactive document");
      if (!preview) expect(html).toMatch(/<fieldset[^>]*disabled=""[^>]*data-active-shell=""/);
    }
  });

  it("uses the site's current dataset in public, signed-out and admin renders", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    try {
      const site = path.join(project, "remote/content/sites/blog");
      const file = path.join(site, "public-data/market.json");
      const active = "```calc\ninput n = 3\ntotal = n * market.prices[0]\n```\n\n:value[total]";
      write(path.join(site, "assets/stock.md"), active);
      const fence = '````active-md data="market"\n' + active + '\n````';
      const asset = '<ActiveDocument source="../assets/stock.md" data="market" />';
      for (const price of [11, 12]) {
        write(file, JSON.stringify({ prices: [price] }));
        for (const source of [fence, asset]) {
          const params = { siteSlug: "blog", source };
          for (const signedOut of [true, false]) {
            const html = renderToStaticMarkup(await compileSitePageMdx({ ...params, signedOut }));
            expect(html).toContain(`>${price * 3}</output>`);
            expect(html).toContain("data-active-calc");
          }
          const preview = await serializeSiteMdxPreviewHtml(params);
          expect(preview.ok && preview.html).toContain(`>${price * 3}</output>`);
        }
      }
      for (const source of [
        fence.replace("market", "absent"),
        fence.replace('data="market"', 'data="../market"'),
        fence.replace('data="market"', 'data="market" data="market"'),
        asset.replace('data="market"', 'data="market" data="market"'),
        '<ActiveDocumentInline content="hello" data="market" />',
      ]) {
        const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", source }));
        expect(html).toContain('data-content-error="ActiveDocument"');
        expect(html).not.toContain("data-active-calc");
      }
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("sanitizes site ActiveMD and keeps MDX JavaScript blocked", async () => {
    const html = renderToStaticMarkup(
      await compileSitePageMdx({
        siteSlug: "demo-site",
        source: "````active-md\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\nHello\n````\n\n{1 + 2}",
      })
    );
    expect(html).toContain("Hello");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain(">3<");
  });

  it("loads <ActiveDocument> from the site's own assets only", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    try {
      expect(readSiteActiveDocument("blog", "../assets/savings.md")).toContain("input years");
      const html = renderToStaticMarkup(
        await compileSitePageMdx({ siteSlug: "blog", source: '<ActiveDocument source="../assets/savings.md" />' })
      );
      expect(html).toContain('data-active-input="years"');
      expect(html).toContain("1,628.89");
      expect(html).not.toContain('role="alert"');

      // Sites and offerings don't read each other's assets.
      expect(() => readSiteActiveDocument("course", "../assets/lesson.md")).toThrow();
      expect(() => readActiveDocument("blog", "../assets/savings.md")).toThrow();
      for (const source of ["../assets/../site.yaml", "../assets/../../../../config/sources.yaml", "https://x/a.md", "../assets/missing.md", "../assets/savings.mdx"]) {
        expect(() => readSiteActiveDocument("blog", source)).toThrow();
      }
      // Symlinks inside assets/ are refused.
      fs.symlinkSync(path.join(project, "config/sources.yaml"), path.join(project, "remote/content/sites/blog/assets/leak.md"));
      expect(() => readSiteActiveDocument("blog", "../assets/leak.md")).toThrow();
      const bad = renderToStaticMarkup(
        await compileSitePageMdx({ siteSlug: "blog", source: '<ActiveDocument source="../assets/leak.md" />' })
      );
      expect(bad).toContain('role="alert"');
      expect(bad).not.toContain("customers:");
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("works when the project itself is reached through a symlinked folder", () => {
    const project = siteProject();
    const alias = path.join(fs.realpathSync(os.tmpdir()), `active-site-alias-${process.pid}`);
    fs.symlinkSync(project, alias);
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(alias);
    try {
      expect(readSiteActiveDocument("blog", "../assets/savings.md")).toContain("input years");
      expect(readActiveDocument("course", "../assets/lesson.md")).toBe("lesson calc");
    } finally {
      cwd.mockRestore();
      fs.rmSync(alias, { force: true });
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("calculator IDs (scenario)", () => {
  it("lessons and site pages take them on fences and files; only site pages can share, and previews save nothing", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    try {
      const doc = "```calc\ninput x = 2\n```\n\n:edit{input=x}";
      write(path.join(project, "remote/content/offerings/course/assets/lesson.md"), doc);
      const fence = '````active-md scenario="growth"\n' + doc + "\n````";
      const share = { path: "/s/blog", language: "en" as const, article: "a".repeat(32) };
      const render = (body: React.ReactNode) => renderToStaticMarkup(<LegacyInputsProvider share={share}>{body}</LegacyInputsProvider>);
      for (const name of ["lesson", "savings"]) {
        const file = `<ActiveDocument source="../assets/${name}.md" scenario="growth" />`;
        for (const source of name === "lesson" ? [fence, file] : [file]) {
          const params = { offeringSlug: "course", source, videos: {}, resources: {} };
          if (name === "lesson") {
            const lesson = render(await compileLessonMdxContent(params));
            expect(lesson).toContain('data-scenario-id="growth"');
            // What sharing and named copies need. Lessons don't have it even inside a page that could share.
            expect(lesson).not.toContain("data-scenario-revision");
            const preview = await serializeLessonMdxPreviewHtml(params);
            expect(preview.ok && preview.html).toContain('data-active-input="x"');
            expect(preview.ok && preview.html).not.toMatch(/data-scenario-id|data-active-persist/);
          } else {
            const page = render(await compileSitePageMdx({ siteSlug: "blog", source }));
            expect(page).toContain('data-scenario-id="growth"');
            expect(page).toContain("data-scenario-revision");
          }
        }
      }
      const inline = render(await compileLessonMdxContent({ offeringSlug: "course", source: '<ActiveDocumentInline content="hello" scenario="growth" />', videos: {}, resources: {} }));
      expect(inline).toContain('data-content-error="ActiveDocument"');
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("Calc libraries shared by language sites", () => {
  it("checks offering grants for lesson files, fences and previews on every render", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    try {
      const root = path.join(project, "remote/content");
      const dir = path.join(root, "public-modules/quotes");
      const doc = "```calc\nresult = pricing.cost(3)\n```\n\n:value[result]";
      const fence = '````active-md shared="quotes"\n' + doc + '\n````';
      const file = '<ActiveDocument source="../assets/quote.md" shared="quotes" />';
      write(path.join(root, "offerings/course/assets/quote.md"), doc);
      write(path.join(dir, "pricing.calc"), "fn cost(n) n * 17\nexport {cost}");
      for (const offerings of [["course"], []]) {
        write(path.join(dir, "manifest.json"), JSON.stringify({
          sites: ["blog"], offerings, modules: [{ name: "pricing", kind: "calc" }],
        }));
        for (const source of [fence, file, file.replace("shared=", 'data="market" shared='),
          file.replace("shared=", 'offeringSlug="course" data=')]) {
          const params = { offeringSlug: "course", source, videos: {}, resources: {} };
          const html = renderToStaticMarkup(await compileLessonMdxContent(params));
          const preview = await serializeLessonMdxPreviewHtml(params);
          expect(preview.ok).toBe(true);
          for (const output of [html, preview.ok && preview.html]) {
            if (offerings.length && (source === fence || source === file)) {
              expect(output).toContain(">51</output>");
            } else {
              expect(output).toContain('data-content-error="ActiveDocument"');
              expect(output).not.toContain("data-active-calc");
            }
          }
        }
      }
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("uses one library for public pages and previews and checks permission before reusing HTML", async () => {
    const project = siteProject();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    try {
      const root = path.join(project, "remote/content");
      const dir = path.join(root, "public-modules/quotes");
      const allow = (sites: string[]) => write(path.join(dir, "manifest.json"), JSON.stringify({
        sites, modules: [{ name: "rates", kind: "value" }, { name: "pricing", kind: "calc" }],
      }));
      const doc = "```calc\ninput n = 3\ntotal = pricing.cost(n)\n```\n\n:value[total]";
      const fence = '````active-md shared="quotes"\n' + doc + '\n````';
      const asset = '<ActiveDocument source="../assets/quote.md" shared="quotes" />';
      for (const slug of ["blog", "second"]) {
        write(path.join(root, "sites", slug, "site.yaml"), "title: Site\nvisibility: public\nnavigation: []\n");
        write(path.join(root, "sites", slug, "assets/quote.md"), doc);
      }
      allow(["blog", "second"]);
      write(path.join(dir, "rates.json"), '{"price":17}');
      const library = (extra: number) =>
        write(path.join(dir, "pricing.calc"), `import rates\nfn cost(n) rates.price * n + ${extra}\nexport {cost}`);
      for (const extra of [0, 2]) {
        library(extra);
        const revisions: string[] = [];
        for (const source of [fence, fence.replace('shared="quotes"', 'shared="quotes" scenario="growth"')]) {
          const body = await compileSitePageMdx({ siteSlug: "blog", source });
          const share = { path: "/s/blog", language: "en" as const, article: "a".repeat(32) };
          const html = renderToStaticMarkup(<LegacyInputsProvider share={share}>{body}</LegacyInputsProvider>);
          if (source !== fence) expect(html).toContain('data-scenario-id="growth"');
          revisions.push(/data-scenario-revision="([a-f0-9]{32})"/.exec(html)![1]!);
        }
        expect(revisions[0]).toBe(revisions[1]);
        for (const siteSlug of ["blog", "second"]) {
          for (const source of [fence, asset]) {
            const params = { siteSlug, source };
            const html = renderToStaticMarkup(await compileSitePageMdx({ ...params, signedOut: true }));
            const preview = await serializeSiteMdxPreviewHtml(params);
            expect(html).toContain(`>${51 + extra}</output>`);
            expect(preview.ok && preview.html).toContain(`>${51 + extra}</output>`);
          }
        }
      }
      allow(["blog"]);
      for (const [siteSlug, source] of [
        ["second", fence], ["second", asset],
        ["blog", fence.replace("shared=", 'data="quotes" shared=')],
        ["blog", asset.replace("shared=", 'data="quotes" shared=')],
        ["blog", asset.replace("shared=", 'shared="quotes" shared=')],
        ["blog", '<ActiveDocumentInline shared="quotes" content="Hi" />'],
      ] as const) {
        const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug, source }));
        expect(html).toContain('data-content-error="ActiveDocument"');
        expect(html).not.toContain("data-active-calc");
      }
    } finally {
      cwd.mockRestore();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});
