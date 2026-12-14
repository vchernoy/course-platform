import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Fast Origin Transfer (#257): links shared by all site pages don't prefetch dynamically.
describe("site pages: what reaches the server", () => {
  it("header, navigation, footer and account links don't prefetch", () => {
    for (const file of ["components/site/site-routes.tsx", "components/site/SiteAccountLink.tsx"]) {
      const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
      const links = source.match(/<Link\b[^>]*>/g) ?? [];
      expect(links.length, file).toBeGreaterThan(0);
      for (const link of links) expect(link, file).toContain("prefetch={false}");
    }
  });
});
