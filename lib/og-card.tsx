import fs from "fs";
import path from "path";
import { ImageResponse } from "next/og";
import { PLATFORM_DOMAIN, PLATFORM_NAME, PLATFORM_TAGLINE, platformMarkDataUri } from "@/lib/brand";
import { loadSite, loadSitePageSource } from "@/lib/sites";
import { sitePageView } from "@/lib/site-access";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { isSafeSlug } from "@/lib/slug";

export const OG_SIZE = { width: 1200, height: 630 };

const IVORY = "#f7f0e3";
const INK = "#15151a";
const COBALT = "#1d4ed8";

/** Inter (OFL, brand/fonts/LICENSE-Inter.txt), Latin + Cyrillic, regular and extra-bold. Read once. */
let fonts: { name: string; data: Buffer; weight: 400 | 800; style: "normal" }[] | null = null;
function ogFonts() {
  if (fonts) return fonts;
  const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "brand", "fonts");
  fonts = (["latin", "cyrillic"] as const).flatMap((subset) =>
    ([400, 800] as const).map((weight) => ({
      name: "Inter",
      data: fs.readFileSync(path.join(dir, `inter-${subset}-${weight}-normal.woff`)),
      weight,
      style: "normal" as const,
    }))
  );
  return fonts;
}

type Card = { kicker: string; title: string; description?: string; footer: string };

function card({ kicker, title, description, footer }: Card) {
  const mark = platformMarkDataUri();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: IVORY, padding: "72px 88px", fontFamily: "Inter" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 30, fontWeight: 800, color: COBALT, letterSpacing: 1 }}>{kicker}</div>
          <div style={{ fontSize: title.length > 40 ? 64 : 80, fontWeight: 800, color: INK, lineHeight: 1.08, marginTop: 20, letterSpacing: -1 }}>{title}</div>
          {description ? <div style={{ fontSize: 32, color: "#3f3f46", lineHeight: 1.3, marginTop: 28 }}>{description}</div> : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={mark} width={56} height={56} alt="" />
          <div style={{ fontSize: 26, color: "#52525b" }}>{footer}</div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts: ogFonts() }
  );
}

/** The platform's generic card: used whenever a page isn't open to anonymous visitors. */
export function platformCard() {
  return card({ kicker: PLATFORM_DOMAIN, title: PLATFORM_NAME, description: PLATFORM_TAGLINE, footer: PLATFORM_NAME });
}

/**
 * A site page's link preview (#73 follow-up). Crawlers are anonymous, so the card shows a page's
 * title and description only when an anonymous visitor may open it; drafts, scheduled and private
 * pages (and missing ones) get the platform card, revealing nothing.
 */
export function sitePageCard(siteSlug: string, pageSlug: string) {
  if (!isSafeSlug(siteSlug) || (pageSlug !== "index" && !isSafeSlug(pageSlug))) return platformCard();
  try {
    const site = loadSite(siteSlug);
    if (!sitePageView(site, pageSlug, { isTeam: false }, Date.now())) return platformCard();
    let source: string | null = null;
    try {
      source = loadSitePageSource(siteSlug, pageSlug);
    } catch {
      return platformCard();
    }
    const title = sitePageTitle(site, pageSlug, source);
    const description = sitePageDescription(source);
    return card({ kicker: site.title, title, description, footer: `Powered by ${PLATFORM_NAME}` });
  } catch {
    return platformCard();
  }
}
