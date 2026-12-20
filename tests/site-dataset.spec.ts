import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSiteDatasetName, renderPublicBundle, renderSiteDataset } from "../lib/site-dataset";

const source = "```calc\nvalue = market.prices[0] * 2\n```\n\n:value[value]";
const data = '{"prices":[17]}';
const write = (file: string, value: string | Buffer) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};

describe("site-local public datasets", () => {
  let root: string;
  let site: string;
  let file: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "site-dataset-")));
    write(path.join(root, "config/sources.yaml"), "customers:\n  - id: a\n    sources:\n      - dir: first\n  - id: b\n    sources:\n      - dir: other\n");
    fs.mkdirSync(path.join(root, "other"));
    site = path.join(root, "first/content/sites/blog");
    write(path.join(site, "site.yaml"), "title: Blog\n");
    file = path.join(site, "public-data/market.json");
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("uses the current site and immediately sees changes, invalidation and removal", () => {
    const second = path.join(root, "other/content/sites/news");
    write(path.join(second, "site.yaml"), "title: News\n");
    write(path.join(second, "public-data/market.json"), '{"prices":[25]}');
    write(path.join(site, "assets/market.json"), data);
    expect(renderSiteDataset("news", source, "market")).toMatchObject({ ok: true, html: expect.stringContaining(">50</output>") });
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
    write(file, data);
    expect(renderSiteDataset("blog", source, "market")).toMatchObject({ ok: true, html: expect.stringContaining(">34</output>") });
    write(file, '{"prices":[18]}');
    expect(renderSiteDataset("blog", source, "market")).toMatchObject({ ok: true, html: expect.stringContaining(">36</output>") });
    write(file, "invalid");
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
    fs.unlinkSync(file);
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
  });

  it("requires a simple dataset name and a uniquely registered site", () => {
    write(file, data);
    expect(isSiteDatasetName("m_" + "1".repeat(62))).toBe(true);
    for (const name of ["", "a".repeat(65), "market.json", "_test", "Market", "1market", "../market", "dir\\file", "https://url", "x-y"]) {
      expect(isSiteDatasetName(name)).toBe(false);
      expect(renderSiteDataset("blog", "hello", name).ok).toBe(false);
    }
    expect(renderSiteDataset("missing", "hello", "market").ok).toBe(false);
    write(path.join(root, "other/content/sites/blog/site.yaml"), "title: Other\n");
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
  });

  it("rejects site aliases, linked directories and linked files even within one source", () => {
    const sibling = path.join(site, "../sibling");
    write(path.join(sibling, "site.yaml"), "title: Sibling\n");
    const target = path.join(sibling, "public-data/market.json");
    write(target, data);
    fs.symlinkSync(sibling, path.join(site, "../alias"), "dir");
    expect(renderSiteDataset("alias", source, "market").ok).toBe(false);
    fs.symlinkSync(path.dirname(target), path.dirname(file), "dir");
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
    fs.unlinkSync(path.dirname(file));
    fs.mkdirSync(path.dirname(file));
    fs.symlinkSync(target, file);
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
  });

  it("refuses a link to another customer’s file and a link above the sites directory", () => {
    const other = path.join(root, "other/private.json");
    write(other, data);
    fs.mkdirSync(path.dirname(file));
    fs.symlinkSync(other, file);
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
    fs.unlinkSync(file);
    write(file, data);
    const content = path.join(root, "first/content");
    fs.renameSync(content, path.join(root, "first/alias"));
    fs.symlinkSync("alias", content, "dir");
    expect(renderSiteDataset("blog", source, "market").ok).toBe(false);
  });

  it("refuses duplicate keys at any depth, malformed encodings and oversized files without echoing their contents", () => {
    for (const bad of [
      '{"prices":[42], "prices":[17]}',
      '{"prices":[17],"nested":{"a":1,"\\u0061" :2}}',
      '{"prices":[17],"key":"hidden"',
      Buffer.concat([Buffer.from('{"prices":[17],"key":"'), Buffer.from([0xff]), Buffer.from('"}')]),
      data.padEnd(128 * 1024 + 1),
      '{"prices":[1e999]}',
      '{"prices":[1,"x"]}',
    ]) {
      write(file, bad);
      const result = renderSiteDataset("blog", source, "market");
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(root);
      expect(JSON.stringify(result)).not.toContain("hidden");
    }
    write(file, JSON.stringify({ prices: [17], rows: [{ a: '{"x":1}' }, { a: "}" }] }));
    expect(renderSiteDataset("blog", source, "market").ok).toBe(true);
  });
});

describe("allowlisted public Calc bundles", () => {
  const landing = "```calc\ninput n = 2\ntotal = tax.cost(n)\n```\n\n:value[total]";
  const modules = [{ name: "prices", kind: "value" }, { name: "tax", kind: "calc" }];
  const manifest = { sites: ["blog", "blog-ru"], modules };
  const library = "import prices\nfn cost(n) n * prices.amount\nexport {cost}";
  const render = (slug = "blog", source = landing) => renderPublicBundle({ collection: "sites", slug }, source, "demo");
  let root: string;
  let dir: string;
  const save = (file: string, text: string | Buffer) => write(path.join(dir, file), text);
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "site-bundle-")));
    write(path.join(root, "config/sources.yaml"), "customers:\n  - id: a\n    sources:\n      - dir: first\n      - dir: second\n  - id: b\n    sources:\n      - dir: other\n");
    for (const child of ["first", "second", "other"]) {
      const slug = child === "first" ? "blog" : child;
      write(path.join(root, child, "content/sites", slug, "site.yaml"), "title: Example\n");
    }
    write(path.join(root, "first/content/sites/blog-ru/site.yaml"), "title: Example\n");
    dir = path.join(root, "first/content/public-modules/demo");
    save("manifest.json", JSON.stringify(manifest));
    save("prices.json", '{"amount":17}');
    save("tax.calc", library);
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("shares data and code in dependency order and refreshes both, including after a cache hit", () => {
    const first = render();
    expect(first).toMatchObject({ ok: true, html: expect.stringContaining(">34</output>") });
    expect(render("blog-ru")).toBe(first);
    save("prices.json", '{"amount":5}');
    expect(render()).toMatchObject({ ok: true, html: expect.stringContaining(">10</output>") });
    save("tax.calc", library.replace("n *", "n +"));
    expect(render("blog-ru")).toMatchObject({ ok: true, html: expect.stringContaining(">7</output>") });
    save("manifest.json", JSON.stringify({ ...manifest, sites: ["blog-ru"] }));
    expect(render().ok).toBe(false);
    expect(render("blog-ru").ok).toBe(true);
    fs.unlinkSync(path.join(dir, "tax.calc"));
    expect(render("blog-ru").ok).toBe(false);
  });

  it("binds offering grants to the offering's own source and never caches lesson HTML", () => {
    const lesson = (slug: string) => renderPublicBundle({ collection: "offerings", slug }, landing, "demo");
    for (const child of ["first", "second", "other"]) {
      const slug = child === "first" ? "blog" : child;
      write(path.join(root, child, "content/offerings", slug, "offering.yaml"), "title: Course\n");
    }
    const publicResult = render();
    expect(publicResult.ok).toBe(true);
    expect(lesson("blog").ok).toBe(false); // Same slug, only the site is listed.
    save("manifest.json", JSON.stringify({ ...manifest, offerings: ["blog", "second", "other"] }));
    for (const slug of ["second", "other", "absent"]) expect(lesson(slug).ok).toBe(false);
    const result = lesson("blog");
    expect(result).toMatchObject({ ok: true, html: expect.stringContaining(">34</output>") });
    expect(result).not.toBe(publicResult);
    expect(lesson("blog")).not.toBe(result);
    save("manifest.json", JSON.stringify({ ...manifest, sites: [], offerings: ["blog"] }));
    expect(render().ok).toBe(false);
    expect(lesson("blog").ok).toBe(true);
    for (const offerings of [[], null, "blog", ["*"], ["blog", "blog"], ["blog", 1],
      ["blog", ...Array.from({ length: 64 }, (_, i) => "course-" + i)]]) {
      save("manifest.json", JSON.stringify({ ...manifest, offerings }));
      expect(lesson("blog").ok).toBe(false);
    }
    save("manifest.json", JSON.stringify({ ...manifest, offerings: ["blog"] }));
    write(path.join(root, "other/content/offerings/blog/offering.yaml"), "title: Duplicate\n");
    expect(lesson("blog").ok).toBe(false);
  });

  it("never finds a bundle in another source, even with the same customer or a matching allowlist", () => {
    save("manifest.json", JSON.stringify({ ...manifest, sites: ["blog", "second", "other"] }));
    expect(render().ok).toBe(true);
    for (const slug of ["second", "other", "blog-ru", "absent"]) expect(render(slug).ok).toBe(false);
    write(path.join(root, "other/content/sites/blog/site.yaml"), "title: Duplicate\n");
    expect(render().ok).toBe(false);
  });

  it("rejects a nested configured source that owns the bundle", () => {
    write(path.join(root, "config/sources.yaml"), "customers:\n  - id: a\n    sources:\n      - dir: first\n  - id: b\n    sources:\n      - dir: first/content/public-modules\n");
    expect(render().ok).toBe(false);
  });

  it("requires unique exact names, valid shapes, bounded lists and an explicit allowlist", () => {
    for (const invalid of [
      { sites: ["blog", "blog"] }, { sites: ["blog", "*"] }, { sites: [] },
      { sites: ["blog", ...Array.from({ length: 64 }, (_, i) => "site-" + i)] },
      { path: "tax.calc" }, { modules: [] }, { modules: [...modules, modules[0]] },
      { modules: [{ ...modules[0], path: "tax.calc" }] }, { modules: [null] },
      { modules: [{ name: "prices", kind: "url" }] }, { modules: [...modules].reverse() },
      { modules: [{ name: "../prices", kind: "value" }] },
    ]) {
      save("manifest.json", JSON.stringify({ ...manifest, ...invalid }));
      expect(render("blog", "hello").ok).toBe(false);
    }
    save("manifest.json", '{"sites":["blog"],"\\u0073ites":["blog"],"modules":' + JSON.stringify(modules) + '}');
    expect(render().ok).toBe(false);
    save("manifest.json", JSON.stringify(manifest));
    for (const name of ["../demo", "other/demo", "Demo", "", "demo.json"]) {
      expect(renderPublicBundle({ collection: "sites", slug: "blog" }, "hello", name).ok).toBe(false);
    }
  });

  it("allows one data module or one standalone library, up to eight ordered modules", () => {
    save("manifest.json", JSON.stringify({ ...manifest, modules: modules.slice(0, 1) }));
    expect(render("blog", ":value[prices.amount]").ok).toBe(true);
    save("manifest.json", JSON.stringify({ ...manifest, modules: modules.slice(1) }));
    save("tax.calc", "fn cost(n) n * 5\nexport {cost}");
    expect(render().ok).toBe(true);
    const entries = Array.from({ length: 9 }, (_, i) => ({ name: "data" + i, kind: "value" }));
    for (const entry of entries) save(entry.name + ".json", '{"amount":5}');
    save("manifest.json", JSON.stringify({ ...manifest, modules: entries.slice(0, 8) }));
    expect(render("blog", ":value[data7.amount]").ok).toBe(true);
    save("manifest.json", JSON.stringify({ ...manifest, modules: entries }));
    expect(render("blog", ":value[data7.amount]").ok).toBe(false);
  });

  it.each(["manifest.json", "tax.calc", "prices.json", ".", ".."])("rejects a symlink at %s", (file) => {
    const target = path.join(dir, file);
    const destination = path.join(root, "moved");
    fs.renameSync(target, destination);
    fs.symlinkSync(destination, target);
    expect(render().ok).toBe(false);
  });

  it("counts raw bytes cumulatively and refuses bad data, invalid UTF-8 and invalid libraries", () => {
    const bytes = 128 * 1024 - Buffer.byteLength(JSON.stringify(manifest)) - Buffer.byteLength(library);
    save("prices.json", '{"amount":17}'.padEnd(bytes));
    expect(render().ok).toBe(true);
    save("prices.json", '{"amount":17}'.padEnd(bytes + 1));
    expect(render().ok).toBe(false);
    save("prices.json", '{"amount":17,"amount":17}');
    expect(render().ok).toBe(false);
    save("prices.json", '{"amount":17}');
    for (const text of [Buffer.concat([Buffer.from(library + "\n//"), Buffer.from([0xff])]), "fn broken()", "export {missing}"]) {
      save("tax.calc", text);
      expect(render().ok).toBe(false);
    }
  });
});
