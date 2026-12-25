import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prerender } from "react-dom/static";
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
async function reader(language: "en" | "ru" = "en") {
  const page = language === "en" ? await SiteIndex({ params: Promise.resolve({ siteSlug: "book" }) })
    : await SitePage({ params: Promise.resolve({ siteSlug: "book", pageSlug: "ru" }) });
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
