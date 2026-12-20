import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPublicBundle } from "../lib/site-dataset";
import { clearActiveRenderCache } from "../lib/active-render";

describe("composed public Calc bundles", () => {
  const site = { collection: "sites", slug: "blog" } as const;
  const lesson = { collection: "offerings", slug: "course" } as const;
  const grants = { sites: ["blog"], offerings: ["course"] };
  const value = (name: string) => ({ name, kind: "value" });
  const calc = (name: string) => ({ name, kind: "calc" });
  const source = [
    "```calc", "input n = 2", "total = costs.price(n) + fees.extra(n)",
    "rows = for i in range(1, 2) do { x: i, y: costs.price(i) }", "```", "",
    ":edit[Units]{input=n}", "", ":value[total]", "",
    ":::table[Cost]{rows=rows limit=2}", "::col[Units]{value=row.x}", "::col[Cost]{value=row.y}", ":::",
  ].join("\n");
  const render = (name = "all", text = source) => renderPublicBundle(site, text, name);
  let root: string, base: string;
  function write(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  function manifest(name: string, includes: unknown, modules: unknown[] = [], access: object = grants) {
    write(path.join(base, name, "manifest.json"), JSON.stringify({ ...access, includes, modules }));
  }
  const rates = '{"amount":17}';
  const costs = "import rates\nfn price(n) n * rates.amount\nexport {price}";
  const fees = "import rates\nfn extra(n) n + rates.amount\nexport {extra}";
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bundles-")));
    base = path.join(root, "first/content/public-modules");
    write(path.join(root, "config/sources.yaml"), "customers:\n  - id: a\n    sources:\n      - dir: first\n      - dir: other\n");
    write(path.join(root, "first/content/sites/blog/site.yaml"), "title: Blog\n");
    write(path.join(root, "first/content/offerings/course/offering.yaml"), "title: Course\n");
    fs.mkdirSync(path.join(root, "other"));
    manifest("all", ["left", "right"]);
    manifest("left", ["base"], [calc("costs")]);
    manifest("right", ["base"], [calc("fees")]);
    manifest("base", [], [value("rates")]);
    write(path.join(base, "base/rates.json"), rates);
    write(path.join(base, "left/costs.calc"), costs);
    write(path.join(base, "right/fees.calc"), fees);
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearActiveRenderCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("flattens a diamond once, preserving order, controls, output, generated rows and diagnostics", () => {
    manifest("flat", [], [value("rates"), calc("costs"), calc("fees")]);
    for (const [file, text] of [["rates.json", rates], ["costs.calc", costs], ["fees.calc", fees]]) {
      write(path.join(base, "flat", file), text);
    }
    const first = render();
    expect(first).toMatchObject({ ok: true, html: expect.stringContaining(">53</output>"), messages: [] });
    clearActiveRenderCache();
    expect(render("flat")).toEqual(first);
    write(path.join(base, "base/rates.json"), '{"amount":10}');
    expect(render()).toMatchObject({ ok: true, html: expect.stringContaining(">32</output>") });
    manifest("all", ["right", "left"]);
    write(path.join(base, "right/fees.calc"), "import costs\nfn extra(n) costs.price(n)\nexport {extra}");
    expect(render().ok).toBe(false);
  });

  it("rechecks deep grants before opening any payload even on a warm cache", () => {
    expect(render().ok).toBe(true);
    expect(renderPublicBundle(lesson, source, "all").ok).toBe(true);
    manifest("base", [], [value("rates")], { sites: [] });
    const spy = vi.spyOn(fs, "openSync");
    expect(render().ok).toBe(false);
    expect(renderPublicBundle(lesson, source, "all").ok).toBe(false);
    expect(spy.mock.calls.some(([f]) => /rates\.json|\.calc$/.test(String(f)))).toBe(false);
    spy.mockRestore();
    manifest("base", [], [value("rates")], { sites: ["blog"] });
    expect(render().ok).toBe(true);
    expect(renderPublicBundle(lesson, source, "all").ok).toBe(false);
  });

  it("rejects malformed includes, cycles, collisions and duplicate direct dependencies", () => {
    for (const bad of [false, null, "left", ["../left"], ["left", "right", "left"], ["all"], [1]]) {
      manifest("all", bad, [value("rates")]);
      write(path.join(base, "all/rates.json"), rates);
      expect(render("all", "hello").ok).toBe(false);
    }
    manifest("all", ["left", "right"]);
    manifest("base", ["all"], [value("rates")]);
    expect(render().ok).toBe(false);
    manifest("base", [], [value("rates")]);
    manifest("all", ["left", "right"], [value("rates")]);
    expect(render().ok).toBe(false);
  });

  it("does not follow a transitive bundle into other, symlinked or nested sources", () => {
    const child = path.join(base, "base");
    const other = path.join(root, "other/content/public-modules/base");
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.renameSync(child, other);
    expect(render().ok).toBe(false);
    fs.symlinkSync(other, child, "dir");
    expect(render().ok).toBe(false);
    fs.unlinkSync(child);
    fs.renameSync(other, child);
    fs.appendFileSync(path.join(root, "config/sources.yaml"), "      - dir: first/content/public-modules/base\n");
    expect(render().ok).toBe(false);
  });

  it("counts longest paths through a previously visited subtree and bounds distinct bundles", () => {
    manifest("middle", ["left"]);
    manifest("all", ["left", "middle", "right"]);
    expect(render().ok).toBe(true);
    manifest("long", ["middle"]);
    manifest("all", ["left", "long", "right"]);
    expect(render().ok).toBe(false);
    const extras = ["one", "two", "three", "four", "five"];
    for (const extra of extras) manifest(extra, ["base"]);
    manifest("all", ["left", "right", ...extras.slice(0, 4)]);
    expect(render().ok).toBe(true);
    manifest("all", ["left", "right", ...extras]);
    expect(render().ok).toBe(false);
  });

  it("counts each manifest and module once toward one byte and module budget", () => {
    const remaining = 128 * 1024 - ["all", "left", "right", "base"].reduce((n, id) =>
      n + fs.statSync(path.join(base, id, "manifest.json")).size, 0) - costs.length - fees.length;
    write(path.join(base, "base/rates.json"), rates.padEnd(remaining));
    expect(render().ok).toBe(true);
    write(path.join(base, "base/rates.json"), rates.padEnd(remaining + 1));
    expect(render().ok).toBe(false);
    write(path.join(base, "base/rates.json"), rates);
    const extras = Array.from({ length: 6 }, (_, i) => value("v" + i));
    for (const extra of extras) write(path.join(base, "all", extra.name + ".json"), rates);
    manifest("all", ["left", "right"], extras.slice(0, 5));
    expect(render().ok).toBe(true);
    manifest("all", ["left", "right"], extras);
    expect(render().ok).toBe(false);
  });
});
