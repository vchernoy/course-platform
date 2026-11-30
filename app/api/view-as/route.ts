import { NextResponse, type NextRequest } from "next/server";
import { canEditOffering, getCurrentUserEmail } from "@/lib/authz";
import { isSafeSlug } from "@/lib/slug";
import { VIEW_AS_COOKIE, VIEW_AS_MAX_AGE_SECONDS, parseViewAs, viewAsReturnPath } from "@/lib/view-as";

/**
 * Owners and editors switch "view as" (student / visitor / off). Form fields: `offering` (whose
 * editor rights are checked), `mode` (student | visitor | off), `return` (a path on this site).
 */
export async function POST(request: NextRequest) {
  // Same-site forms only.
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });

  const form = await request.formData().catch(() => null);
  if (!form) return new NextResponse("Bad request", { status: 400 });
  const offering = String(form.get("offering") ?? "");
  if (!isSafeSlug(offering)) return new NextResponse("Bad request", { status: 400 });
  if (!canEditOffering(await getCurrentUserEmail(), offering)) return new NextResponse("Forbidden", { status: 403 });

  const mode = parseViewAs(form.get("mode"));
  const to = new URL(viewAsReturnPath(form.get("return"), offering, mode), request.nextUrl.origin);
  const res = NextResponse.redirect(to, 303);
  if (mode) {
    res.cookies.set(VIEW_AS_COOKIE, mode, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: VIEW_AS_MAX_AGE_SECONDS,
    });
  } else {
    res.cookies.delete(VIEW_AS_COOKIE);
  }
  return res;
}
