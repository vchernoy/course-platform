import fs from "fs";
import path from "path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { PLATFORM_DOMAIN, PLATFORM_NAME, PLATFORM_TAGLINE, platformMarkDataUri } from "@/lib/brand";
import { loadSite, loadSitePageSource } from "@/lib/sites";
import { sitePageView } from "@/lib/site-access";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { isSafeSlug } from "@/lib/slug";
import { safeSiteAssetFilePath } from "@/lib/site-assets";

export const OG_SIZE = { width: 1200, height: 630 };
/** Cards are served as JPEG: ImageResponse draws a PNG of ~270 KB, the JPEG is a fraction of that (#257). */
export const OG_CONTENT_TYPE = "image/jpeg";

const IVORY = "#f7f0e3";
const INK = "#15151a";
const COBALT = "#1d4ed8";

/**
 * The card as a JPEG. Link previews are fetched by every chat and crawler a link is posted to, and
 * each uncached fetch counts against the Vercel Fast Origin Transfer budget, so size matters here.
 */
async function asJpeg(png: ImageResponse): Promise<Response> {
  const jpeg = await sharp(Buffer.from(await png.arrayBuffer()))
    .flatten({ background: IVORY })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
  return new Response(new Uint8Array(jpeg), { headers: { "content-type": OG_CONTENT_TYPE } });
}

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

/**
 * A page with its own picture: the picture fills the card, with the site's name in a small label.
 * No title or description on it: Facebook, Telegram and others print those as text under the image,
 * and Facebook shows only a middle strip of the image in feeds and comments, so text on the image
 * gets cut and every card looks alike. Pictures should keep their subject in the middle.
 */
function pictureCard(picture: string, kicker: string) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: IVORY, fontFamily: "Inter" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={picture} width={OG_SIZE.width} height={OG_SIZE.height} alt="" style={{ objectFit: "cover" }} />
        <div style={{ position: "absolute", left: 40, bottom: 36, display: "flex", padding: "10px 22px", borderRadius: 999, background: "rgba(21,21,26,0.72)", color: "#fff", fontSize: 26, fontWeight: 800 }}>{kicker}</div>
      </div>
    ),
    { ...OG_SIZE, fonts: ogFonts() }
  );
}

/**
 * The page's own picture (`pages.<slug>.image` in site.yaml) as a data URI, or undefined when it has
 * none or the file can't be read (the card then has no picture rather than failing).
 */
function pagePicture(siteSlug: string, image: string | undefined): string | undefined {
  if (!image) return undefined;
  const file = safeSiteAssetFilePath(siteSlug, image.split("/"));
  if (!file) return undefined;
  try {
    const mime = file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** The platform's generic card: used whenever a page isn't open to anonymous visitors. */
export function platformCard(): Promise<Response> {
  return asJpeg(card({ kicker: PLATFORM_DOMAIN, title: PLATFORM_NAME, description: PLATFORM_TAGLINE, footer: PLATFORM_NAME }));
}

/**
 * A site page's link preview (#73 follow-up). Crawlers are anonymous, so the card shows a page's
 * title and description only when an anonymous visitor may open it; drafts, scheduled and private
 * pages (and missing ones) get the platform card, revealing nothing. A page with
 * `pages.<slug>.image` in site.yaml gets that picture instead of the text card. Served as JPEG.
 */
export function sitePageCard(siteSlug: string, pageSlug: string): Promise<Response> {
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
    const picture = pagePicture(siteSlug, site.pages?.[pageSlug]?.image);
    if (picture) return asJpeg(pictureCard(picture, site.title));
    return asJpeg(card({ kicker: site.title, title, description, footer: `Powered by ${PLATFORM_NAME}` }));
  } catch {
    return platformCard();
  }
}
