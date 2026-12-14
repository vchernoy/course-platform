import { describe, expect, it } from "vitest";
import { platformCard, sitePageCard } from "@/lib/og-card";

// Link previews go out as small JPEGs (#257): each uncached fetch counts against Fast Origin Transfer.
describe("link-preview cards", () => {
  it("are JPEG and a fraction of the old ~270 KB PNG", async () => {
    for (const res of [await platformCard(), await sitePageCard("demo-site", "about"), await sitePageCard("no-such-site", "index")]) {
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
      expect(bytes.length).toBeLessThan(120_000);
    }
  }, 30_000);
});
