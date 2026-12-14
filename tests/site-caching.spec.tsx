import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as siteCard from "../app/s/[siteSlug]/opengraph-image";
import * as pageCard from "../app/s/[siteSlug]/[pageSlug]/opengraph-image";

// Fast Origin Transfer (#257): link-preview cards are cached (ISR), and links that appear on every site
// page don't prefetch, since each prefetch of a dynamic page is a server render.
describe("site pages: what reaches the server", () => {
  it("link-preview cards are JPEG, rendered on first request and then cached for a day", async () => {
    for (const mod of [siteCard, pageCard]) {
      expect(mod.revalidate).toBe(86400);
      expect(mod.contentType).toBe("image/jpeg");
      expect(await mod.generateStaticParams()).toEqual([]);
    }
  });

  it("header, navigation, footer and account links don't prefetch", () => {
    for (const file of ["components/site/site-routes.tsx", "components/site/SiteAccountLink.tsx"]) {
      const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
      const links = source.match(/<Link\b[^>]*>/g) ?? [];
      expect(links.length, file).toBeGreaterThan(0);
      for (const link of links) expect(link, file).toContain("prefetch={false}");
    }
  });
});
