import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readActiveDocument, readSiteActiveDocument } from "../lib/active-document";
import { serializeSiteMdxPreviewHtml } from "../lib/mdx-site-preview-serialize";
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
