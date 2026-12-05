import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "node:stream";
import { auth } from "@clerk/nextjs/server";
import { logDevWarning, logProdDiagnostic } from "@/lib/logger";
import { assetSecurityHeaders, mimeForFile } from "@/lib/offering-assets";
import { safeSiteAssetFilePath } from "@/lib/site-assets";
import { loadSite } from "@/lib/sites";
import { siteAssetAccess } from "@/lib/site-access";
import { currentSiteViewer } from "@/lib/site-viewer";
import { isSafeSlug } from "@/lib/slug";

type RouteCtx = { params: Promise<{ siteSlug: string; path: string[] }> };

/**
 * Site asset access follows the site (lib/site-access.ts, #73):
 * - **Open public / unlisted site:** served **without** Clerk — intentional, because the site HTML on
 *   `/s/*` is already public; asset URLs are not a separate confidentiality boundary (images of a
 *   draft or narrowed page inside such a site are reachable by URL).
 * - **Private, draft or not-yet-open site:** signed-in Clerk user who is on the site's team
 *   (`canAdminAccessSite`) or, once it is open, in its `sharedWith` (site or any page).
 */
export async function GET(_req: Request, ctx: RouteCtx) {
  const { siteSlug, path: segments } = await ctx.params;

  if (!isSafeSlug(siteSlug)) {
    return new Response("Not found", { status: 404 });
  }

  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const now = Date.now();
  const isPublic = siteAssetAccess(site, null, now) === "public";

  if (!isPublic) {
    const { userId } = await auth();
    if (!userId) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (siteAssetAccess(site, await currentSiteViewer(siteSlug), now) !== "allowed") {
      return new Response("Forbidden", { status: 403 });
    }
  }

  const filePath = safeSiteAssetFilePath(siteSlug, segments);
  if (!filePath) {
    return new Response("Not found", { status: 404 });
  }

  const cacheControl = isPublic ? "public, max-age=3600" : "private, max-age=3600";

  try {
    const st = await stat(filePath);
    if (!st.isFile()) {
      return new Response("Not found", { status: 404 });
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
    return new Response("Not found", { status: 404 });
  }
}
