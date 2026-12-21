import { describe, expect, it, vi } from "vitest";

const searched: string[] = [];
vi.mock("minisearch", () => ({
  default: class {
    addAll() {}
    search(q: string) {
      searched.push(q);
      return [];
    }
  },
}));
vi.mock("@/lib/offerings", () => ({
  loadOffering: () => ({ modules: [] }),
  loadLessonSource: () => "",
}));

import { MAX_SEARCH_QUERY_CHARS, normalizeSearchQuery, searchOfferingLessons } from "@/lib/offering-search";

describe("search query length", () => {
  it("is cut at the limit and trimmed", () => {
    expect(MAX_SEARCH_QUERY_CHARS).toBe(100);
    expect(normalizeSearchQuery("  rocket  ")).toBe("rocket");
    expect(normalizeSearchQuery("a".repeat(100))).toBe("a".repeat(100));
    expect(normalizeSearchQuery("a".repeat(5000))).toBe("a".repeat(100));
    expect(normalizeSearchQuery(`${"a".repeat(99)} bbb`)).toBe("a".repeat(99));
    expect(normalizeSearchQuery("   ")).toBe("");
  });

  it("the index is asked with the shortened query", () => {
    searchOfferingLessons("course", "word ".repeat(1000));
    expect(searched).toHaveLength(1);
    expect(searched[0]!.length).toBeLessThanOrEqual(100);
    expect(searchOfferingLessons("course", " ".repeat(500))).toEqual([]);
    expect(searched).toHaveLength(1);
  });
});
