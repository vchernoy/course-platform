import { beforeEach, describe, expect, it, vi } from "vitest";
import { approvedPythonSite, type TrustedPythonSite } from "../lib/site-python-trust";
import { findCollectionItem } from "../lib/content-roots";
import { loadSourcesConfig } from "../lib/sources";
import { isFreshGitHubSource } from "../lib/source-provenance";
vi.mock("../lib/content-roots", () => ({ findCollectionItem: vi.fn() }));
vi.mock("../lib/sources", () => ({ loadSourcesConfig: vi.fn() }));
vi.mock("../lib/source-provenance", () => ({ isFreshGitHubSource: vi.fn() }));
const approved: TrustedPythonSite = { site: "book", customer: "author", sourceId: "book-repo", sourceType: "github", repo: "author/book", ref: "main", path: "content-root" };
const item = { slug: "book", customer: "author", root: { customer: "author", sourceId: "book-repo", sourceType: "github" as const, dir: "/example" }, dir: "/example/content/sites/book" };
const source = { id: "book-repo", type: "github" as const, repo: "author/book", ref: "main", path: "content-root" };
const registry = (patch = {}) => ({ customers: [{ id: "author", sources: [{ ...source, ...patch }] }] });
beforeEach(() => { vi.mocked(findCollectionItem).mockReset().mockReturnValue(item); vi.mocked(loadSourcesConfig).mockReset().mockReturnValue(registry()); vi.mocked(isFreshGitHubSource).mockReset().mockReturnValue(true); });
describe("trusted Python source approval", () => {
  it("defaults to no approved sites; never resolves a non-approved slug", () => {
    expect(approvedPythonSite("book")).toBe(false);
    expect(approvedPythonSite("other", [approved])).toBe(false);
    expect(findCollectionItem).not.toHaveBeenCalled();
  });
  it("requires the canonical item and configured customer/source/ref/path to match", () => {
    expect(approvedPythonSite("book", [approved])).toBe(true);
    for (const patch of [{ repo: "other/book" }, { ref: "next" }, { ref: undefined }, { path: "different" }, { id: "other" }]) {
      vi.mocked(loadSourcesConfig).mockReturnValue(registry(patch));
      expect(approvedPythonSite("book", [approved])).toBe(false);
    }
    vi.mocked(loadSourcesConfig).mockReturnValue(registry());
    vi.mocked(findCollectionItem).mockReturnValue({ ...item, customer: "other" });
    expect(approvedPythonSite("book", [approved])).toBe(false);
    vi.mocked(findCollectionItem).mockReturnValue({ ...item, root: { ...item.root, sourceType: "dir" } });
    expect(approvedPythonSite("book", [approved])).toBe(false);
  });
  it("requires current fresh materialization for GitHub even with exact approved configured identity", () => {
    vi.mocked(isFreshGitHubSource).mockReturnValue(false);
    expect(approvedPythonSite("book", [approved])).toBe(false);
    expect(isFreshGitHubSource).toHaveBeenCalledWith(process.cwd(), "author", source);
  });
  it("fails closed on missing or ambiguous roots and unreadable registry", () => {
    vi.mocked(findCollectionItem).mockReturnValue(null);
    expect(approvedPythonSite("book", [approved])).toBe(false);
    vi.mocked(findCollectionItem).mockImplementation(() => { throw Error("duplicate site"); });
    expect(approvedPythonSite("book", [approved])).toBe(false);
    vi.mocked(findCollectionItem).mockReturnValue(item);
    vi.mocked(loadSourcesConfig).mockImplementation(() => { throw Error("bad registry"); });
    expect(approvedPythonSite("book", [approved])).toBe(false);
  });
});
