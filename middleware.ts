import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

// Referral links (#24; lib/referrals.ts): /p/<course>?ref=<code> keeps the code 30 days, last click
// wins. Only its shape is checked here; checkout verifies the signature.
const REF_COOKIE = "cp_ref";
const REF_CODE_RE = /^user_[A-Za-z0-9]{10,64}\.[A-Za-z0-9_-]{16}$/;

const isProtectedRoute = createRouteMatcher([
  "/offerings(.*)",
  "/dashboard(.*)",
  "/courses(.*)",
  "/admin(.*)",
]);

export default clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) {
    await auth.protect();
  }
  const ref = req.nextUrl.searchParams.get("ref");
  if (ref && req.nextUrl.pathname.startsWith("/p/") && REF_CODE_RE.test(ref)) {
    const res = NextResponse.next();
    res.cookies.set(REF_COOKIE, ref, { maxAge: 30 * 24 * 3600, httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/" });
    return res;
  }
});

export const config = {
  matcher: [
    "/((?!.*\\..*|_next).*)",
    "/",
    "/(api|trpc)(.*)",
  ],
};
