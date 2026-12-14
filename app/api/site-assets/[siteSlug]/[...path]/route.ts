import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "node:stream";
import { auth } from "@clerk/nextjs/server";
import { siteAssetServing } from "@/lib/asset-access";
import { logDevWarning, logProdDiagnostic } from "@/lib/logger";
import { assetNotFound, assetSecurityHeaders, mimeForFile } from "@/lib/offering-assets";
import { safeSiteAssetFilePath } from "@/lib/site-assets";
import { loadSite } from "@/lib/sites";
import { siteAssetAccess, type SiteViewer } from "@/lib/site-access";
import { currentSiteViewer } from "@/lib/site-viewer";
import { isSafeSlug } from "@/lib/slug";

type RouteCtx = { params: Promise<{ siteSlug: string; path: string[] }> };

/**
 * Site asset access (lib/site-access.ts, #73; per file, lib/asset-access.ts):
 * - **The site:** an open public or unlisted site needs no sign-in; a private, draft or not-yet-open
 *   site needs a signed-in member of its team (`canAdminAccessSite`) or, once it is open, someone in
 *   its `sharedWith` (site or any page) — 401 / 403 otherwise.
 * - **The file:** one used by pages is served only to someone who can read one of those pages now
 *   (not a draft or scheduled page, a private page they aren't shared on, or a group page they
 *   aren't in); 404 otherwise, the same as a missing file. Files no page uses (layout, logo,
 *   unused files) follow the site.
 * - **Caching:** `public` only when anyone may fetch the file (open public or unlisted site, and an
 *   unused file or one on a page anyone can read), kept a day by the CDN; everything else is `private`.
 */
export async function GET(_req: Request, ctx: RouteCtx) {
  const { siteSlug, path: segments } = await ctx.params;

  if (!isSafeSlug(siteSlug)) {
    return assetNotFound();
  }

  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    return assetNotFound();
  }

  const now = Date.now();
  const isPublic = siteAssetAccess(site, null, now) === "public";
  // One Clerk lookup per request, and none for an anonymous file anyone may fetch.
  let viewerLookup: Promise<SiteViewer> | null = null;
  const viewer = () => (viewerLookup ??= currentSiteViewer(siteSlug));

  if (!isPublic) {
    const { userId } = await auth();
    if (!userId) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (siteAssetAccess(site, await viewer(), now) !== "allowed") {
      return new Response("Forbidden", { status: 403 });
    }
  }

  const filePath = safeSiteAssetFilePath(siteSlug, segments);
  if (!filePath) {
    return assetNotFound();
  }

  const serving = await siteAssetServing(siteSlug, site, filePath, isPublic, now, viewer);
  if (!serving) {
    return assetNotFound();
  }
  // A public file changes only with a deploy, which starts a fresh CDN cache: let the CDN keep it a
  // day (s-maxage) so repeat views don't reach this function; browsers still recheck hourly.
  const cacheControl = serving === "public" ? "public, max-age=3600, s-maxage=86400" : "private, max-age=3600";

  try {
    const st = await stat(filePath);
    if (!st.isFile()) {
      return assetNotFound();
    }

    const nodeStream = createReadStream(filePath);
    const webStream = Readable.toWeb(nodeStream) as unknown as BodyInit;

    return new Response(webStream, {
      status: 200,
      headers: {
        "Content-Type": mimeForFile(filePath),
        ...assetSecurityHeaders(filePath),
        "Cache-Control": cacheControl,
        "Content-Length": String(st.size),
      },
    });
  } catch (err) {
    logDevWarning("site-assets:get", err);
    logProdDiagnostic("site-assets", "stream_failed");
    return assetNotFound();
  }
}
