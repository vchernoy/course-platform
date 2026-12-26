import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { freshSourceProof, FRESH_SOURCE_PROOF_FILE } from "../lib/source-provenance";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prerender } from "react-dom/static";
import { fromHtml } from "hast-util-from-html";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import type { TrustedPythonSite } from "../lib/site-python-trust";

const state = vi.hoisted(() => ({ approved: [] as TrustedPythonSite[], mutate: false }));
// Supply a test-only platform approval to the real source resolver. No live config changes.
vi.mock("@/lib/site-python-trust", async original => {
  const actual = await original<typeof import("@/lib/site-python-trust")>();
  return { ...actual, approvedPythonSite: (site: string) => actual.approvedPythonSite(site, state.approved) };
});
vi.mock("@/lib/admin-auth", async original => ({ ...(await original<object>()), canAdminAccessSite: () => true, canAdminMutateSite: () => state.mutate }));
vi.mock("@/lib/authz", async original => ({ ...(await original<object>()), getCurrentUserEmail: async () => "editor@example.com" }));
import SiteIndex from "../app/s-anon/[siteSlug]/page";
import SitePage from "../app/s-anon/[siteSlug]/[pageSlug]/page";
import { previewSiteMdxAction } from "../lib/admin-preview-site-action";

const source = '```python\ndef greet(name):\n    return f"Hello {name}"\n```\n';
const approval: TrustedPythonSite = { site: "book", customer: "demo", sourceId: "self", sourceType: "self" };
const repoRoot = process.cwd();
const tsxLoader = createRequire(import.meta.url).resolve("tsx");
let root: string;
function write(file: string, value: string) {
  const target = path.join(root, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, value);
}
function registry(customer: string) { write("config/sources.yaml", `customers:\n  - id: ${customer}\n    sources:\n      - self: true\n`); }
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "python-route-")));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  registry("demo");
  write("content/sites/book/site.yaml", "title: Example book\nvisibility: public\nnavigation: []\npages:\n  ru:\n    language: ru\n");
  write("content/sites/book/pages/index.mdx", source);
  write("content/sites/book/pages/ru.mdx", source);
  state.approved = []; state.mutate = false;
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
async function reader(language: "en" | "ru" = "en", siteSlug = "book") {
  const page = language === "en" ? await SiteIndex({ params: Promise.resolve({ siteSlug }) })
    : await SitePage({ params: Promise.resolve({ siteSlug, pageSlug: "ru" }) });
  return new Response((await prerender(page)).prelude).text();
}

describe("signed-out real site route and admin preview authorization", () => {
  it("renders default-off site plaintext, then approved same canonical self source in both languages, then refuses a moved customer", async () => {
    const plain = await reader();
    expect(plain).toContain("def greet(name):");
    expect(plain).not.toContain("data-active-highlight");
    expect(plain).not.toContain("data-site-python-host");
    state.approved = [approval];
    for (const language of ["en", "ru"] as const) {
      const html = await reader(language);
      expect(html).toContain('data-site-python-host=""');
      expect(html).toContain('data-active-highlight="python"');
      expect(html).toContain(language === "ru" ? "Лицензии подсветки Python" : "Python syntax highlighting notices");
      expect(html).not.toContain("active-code-keyword");
    }
    registry("different-customer");
    expect(await reader()).not.toContain("data-active-highlight");
  });
  it("SSR and explicitly approved admin preview preserve authored Python asset-like text while rewriting actual links", async () => {
    const code = 'sample = "[diagram](../assets/example.png)"\nprint(sample)\n';
    const body = '[diagram](../assets/example.png)\n\n```python\n' + code + '```\n';
    write("content/sites/book/pages/index.mdx", body);
    state.approved = [approval]; state.mutate = true;
    const preview = await previewSiteMdxAction("book", "index", body, true);
    expect(preview.ok && preview.highlightPython).toBe(true);
    for (const html of [await reader(), preview.ok ? preview.html : ""]) {
      const codes: string[] = [];
      const links: unknown[] = [];
      visit(fromHtml(html, { fragment: true }), "element", node => {
        if (node.tagName === "code" && node.properties.dataActiveHighlight === "python") codes.push(toString(node));
        if (node.tagName === "a") links.push(node.properties.href);
      });
      expect(codes).toEqual([code]);
      expect(links).toContain("/api/site-assets/book/example.png");
    }
  });

  it("approved reader and explicit preview discover eleven Python fences without marking embedded ActiveMD", async () => {
    const code = Array.from({ length: 11 }, (_, i) => '```python\nprint(' + i + ')\n```');
    const body = code.join("\n\n") + "\n\n````active-md\n```python\nprint(99)\n```\n````";
    write("content/sites/book/pages/index.mdx", body);
    write("content/sites/book/pages/ru.mdx", body);
    expect(await reader()).not.toContain("data-active-highlight");
    state.approved = [approval]; state.mutate = true;
    const preview = await previewSiteMdxAction("book", "index", body, true);
    expect(preview.ok && preview.highlightPython).toBe(true);
    for (const html of [await reader("en"), await reader("ru"), preview.ok ? preview.html : ""]) {
      const codes: string[] = [];
      visit(fromHtml(html, { fragment: true }), "element", node => {
        if (node.tagName === "code" && node.properties.dataActiveHighlight === "python") codes.push(toString(node));
      });
      expect(codes).toEqual(Array.from({ length: 11 }, (_, i) => 'print(' + i + ')\n'));
      expect(html).toContain("print(99)");
      expect(html).not.toContain("active-code-keyword");
    }
  });
  it("ordinary preview or unauthorized mutation stays plain; only explicit request by approved site editor marks", async () => {
    state.approved = [approval];
    const plain = await previewSiteMdxAction("book", "index", source, true);
    expect(plain.ok && plain.html).not.toContain("data-active-highlight");
    state.mutate = true;
    const defaultPreview = await previewSiteMdxAction("book", "index", source);
    expect(defaultPreview.ok && defaultPreview.html).not.toContain("data-active-highlight");
    const approved = await previewSiteMdxAction("book", "index", source, true);
    expect(approved.ok && approved.html).toContain('data-active-highlight="python"');
    expect(approved.ok && approved.highlightPython).toBe(true);
    registry("different-customer");
    const moved = await previewSiteMdxAction("book", "index", source, true);
    expect(moved.ok && moved.html).not.toContain("data-active-highlight");
  });
});


function localRepo(repo: string, branch: string, files: Record<string, string>) {
  const dir = path.join(root, "github", `${repo}.git`);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  };
  git("init", "--quiet", "--initial-branch", branch);
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
  }
  git("add", "-A"); git("commit", "--quiet", "-m", "synthetic site fixture");
}
function syncSources(strict = true) {
  // Real sync uses only local test repos through Git's URL rewrite, no network or secrets.
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", SOURCES_STRICT: strict ? "1" : "0", VERCEL: undefined,
    TSX_TSCONFIG_PATH: path.join(repoRoot, "tsconfig.json"),
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${path.join(root, "github")}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/" };
  const result = spawnSync(process.execPath, ["--conditions=import", "--import", tsxLoader, path.join(repoRoot, "scripts/sync-sources.ts")], { cwd: root, env, encoding: "utf8", timeout: 30_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.stdout + result.stderr;
}
function githubRegistry(repo: string, ref: string, sourcePath = "") {
  write("config/sources.yaml", `customers:\n  - id: demo\n    sources:\n      - repo: ${repo}\n        id: book-source\n        ref: ${ref}\n${sourcePath ? `        path: ${sourcePath}\n` : ""}      - repo: demo/stable\n        id: stable-source\n        ref: main\n  - id: other\n    sources:\n      - repo: other/book\n        id: book-source\n        ref: main\n`);
}
const githubApproval: TrustedPythonSite = { site: "book", customer: "demo", sourceId: "book-source", sourceType: "github", repo: "approved/book", ref: "main" };
const stableApproval: TrustedPythonSite = { site: "stable", customer: "demo", sourceId: "stable-source", sourceType: "github", repo: "demo/stable", ref: "main" };
const otherApproval: TrustedPythonSite = { site: "other", customer: "other", sourceId: "book-source", sourceType: "github", repo: "other/book", ref: "main" };
const siteFiles = (slug: string, code: string, prefix = "") => ({
  [`${prefix}content/sites/${slug}/site.yaml`]: `title: ${slug}\nvisibility: public\nnavigation: []\n`,
  [`${prefix}content/sites/${slug}/pages/index.mdx`]: code,
});

it("real sync denies restored stale GitHub bytes under moved approved repo/ref/path but preserves other fresh sources and normal reader/preview", async () => {
  fs.rmSync(path.join(root, "content"), { recursive: true, force: true });
  const oldSource = '```python\nprint("old unapproved bytes")\n```\n';
  const freshCode = '```python\nprint("fresh approved bytes")\n```\n';
  const forged = JSON.stringify({ version: 1, entries: [freshSourceProof("demo", { id: "book-source", type: "github", repo: "approved/book", ref: "main" }, "a".repeat(40))] });
  localRepo("old/book", "old", { ...siteFiles("book", oldSource), ...siteFiles("book", oldSource, "content/nested/"), "source-provenance.json": forged, "content/source-provenance.json": forged });
  localRepo("other/book", "main", siteFiles("other", freshCode));
  localRepo("demo/stable", "main", siteFiles("stable", freshCode));
  githubRegistry("old/book", "old");
  syncSources();
  expect(await reader()).toContain("old unapproved bytes");
  // A forged proof in the old customer's snapshot cannot create the root-level platform manifest.
  write(".next/cache/content-sources-good/demo/source-provenance.json", forged);
  write(FRESH_SOURCE_PROOF_FILE, forged); // stale top-level manifest also must disappear on next sync
  state.approved = [githubApproval, stableApproval, otherApproval]; state.mutate = true;
  for (const changedPath of ["", "content/nested"]) {
    githubRegistry("approved/book", "main", changedPath); // repo missing; strict restore under reused source ID
    if (changedPath) state.approved = [{ ...githubApproval, path: changedPath }, stableApproval, otherApproval];
    expect(syncSources()).toContain("Frozen at their last good sources: demo");
    const html = await reader();
    expect(html).toContain("old unapproved bytes");
    expect(html).not.toContain("data-active-highlight");
    expect(html).not.toContain("data-site-python-host");
    const preview = await previewSiteMdxAction("book", "index", oldSource, true);
    expect(preview.ok && preview.html).toContain("old unapproved bytes");
    expect(preview.ok && preview.html).not.toContain("data-active-highlight");
    expect(await reader("en", "other")).toContain('data-active-highlight="python"');
    const stable = await reader("en", "stable");
    expect(stable).toContain("fresh approved bytes");
    expect(stable).not.toContain("data-active-highlight");
    expect(fs.existsSync(path.join(root, "external-content/demo/source-provenance.json"))).toBe(true);
  }
  // A successful clone of the exact approved tuple really enables coloring again.
  localRepo("approved/book", "main", siteFiles("book", freshCode));
  githubRegistry("approved/book", "main"); state.approved = [githubApproval, stableApproval, otherApproval];
  expect(syncSources()).not.toContain("Frozen at their last good sources: demo");
  const fresh = await reader();
  expect(fresh).toContain("fresh approved bytes");
  expect(fresh).toContain('data-active-highlight="python"');
  expect(await reader("en", "stable")).toContain('data-active-highlight="python"');
  const preview = await previewSiteMdxAction("book", "index", freshCode, true);
  expect(preview.ok && preview.html).toContain('data-active-highlight="python"');
  // Same repo/source ID but a newly approved absent ref still freezes; no proof is emitted.
  githubRegistry("approved/book", "future"); state.approved = [{ ...githubApproval, ref: "future" }, stableApproval, otherApproval];
  // A non-strict partial fetch leaves the successful source visible, but no customer-wide fresh proof.
  expect(syncSources(false)).toContain("skipping demo/book-source");
  const partial = await reader("en", "stable");
  expect(partial).toContain("fresh approved bytes");
  expect(partial).not.toContain("data-active-highlight");
  expect(await reader("en", "other")).toContain('data-active-highlight="python"');
  expect(syncSources()).toContain("Frozen at their last good sources: demo");
  expect(await reader()).toContain("fresh approved bytes");
  expect(await reader()).not.toContain("data-active-highlight");
}, 60_000);
