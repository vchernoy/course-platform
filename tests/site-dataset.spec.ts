import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSiteDatasetName, renderSiteDataset } from "../lib/site-dataset";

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
