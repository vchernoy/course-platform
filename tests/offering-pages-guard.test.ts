/**
 * Every enrolled-only page checks access itself (requireOfferingAccess), and its metadata does too
 * (mayViewOffering). The layout's check alone is not enough: Next.js can render a page segment
 * without re-running its layout on client-side navigation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? pages(p) : e.name === "page.tsx" ? [p] : [];
  });
}

describe("enrolled-only pages guard themselves", () => {
  const found = pages(path.join(process.cwd(), "app", "offerings"));
  it("finds the course pages", () => assert.ok(found.length >= 3, found.join(", ")));
  for (const file of found) {
    it(path.relative(process.cwd(), file), () => {
      const src = fs.readFileSync(file, "utf8");
      assert.match(src, /await requireOfferingAccess\(offeringSlug\)/, "page must call requireOfferingAccess");
      if (/export async function generateMetadata/.test(src)) {
        assert.match(src, /await mayViewOffering\(offeringSlug\)/, "generateMetadata must check mayViewOffering");
      }
    });
  }
});
