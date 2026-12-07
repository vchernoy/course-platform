import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "node:stream";
import { auth } from "@clerk/nextjs/server";
import { isSafeSlug } from "@/lib/slug";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { offeringAssetAllowed } from "@/lib/asset-access";
import { assetNotFound, assetSecurityHeaders, mimeForFile, safeAssetFilePath } from "@/lib/offering-assets";
import { logDevWarning, logProdDiagnostic } from "@/lib/logger";

type RouteCtx = { params: Promise<{ offeringSlug: string; path: string[] }> };

/**
 * Offering asset access:
 * - signed in (401) and allowed into the course (canViewOffering, 403), as before;
 * - a file used by lessons (or a live-session note, an announcement) only for someone who can see
 *   one of them now, e.g. not a draft or scheduled lesson's attachment (lib/asset-access.ts);
 *   otherwise 404, the same as a missing file.
 * Always `private`: whether a file is served depends on the viewer.
 */
export async function GET(_req: Request, ctx: RouteCtx) {
  const { offeringSlug, path: segments } = await ctx.params;

  if (!isSafeSlug(offeringSlug)) {
    return assetNotFound();
  }

  const { userId } = await auth();
  if (!userId) {
    return new Response("Unauthorized", { status: 401 });
  }

  const email = await getCurrentUserEmail();
  if (!(await canViewOffering(email, offeringSlug))) {
    return new Response("Forbidden", { status: 403 });
  }

  const filePath = safeAssetFilePath(offeringSlug, segments);
  if (!filePath) {
    return assetNotFound();
  }

  if (!(await offeringAssetAllowed(offeringSlug, filePath, email))) {
    return assetNotFound();
  }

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
        "Cache-Control": "private, max-age=3600",
        "Content-Length": String(st.size),
      },
    });
  } catch (err) {
    logDevWarning("offering-assets:get", err);
    logProdDiagnostic("offering-assets", "stream_failed");
    return assetNotFound();
  }
}
