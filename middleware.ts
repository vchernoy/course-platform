import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  landingOffering,
  parseRefCookie,
  REF_CODE_RE,
  REF_COOKIE,
  REF_COOKIE_MAX_AGE,
  serializeRefCookie,
  VISITOR_COOKIE,
  withClick,
} from "@/lib/referral-attribution";

// Referral links (#24; lib/referral-attribution.ts): /p/<course>?ref=<code> adds the click to the
// cookie (first and last per course). Only the code's shape is checked here; the profile sync and
// checkout verify the signature. An anonymous browser id (for unique-visitor counts) goes to the
// page in a request header.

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
  const offering = landingOffering(req.nextUrl.pathname);
  if (ref && offering && REF_CODE_RE.test(ref)) {
    const vid = req.cookies.get(VISITOR_COOKIE)?.value;
    const visitor = vid && /^[0-9a-f-]{36}$/.test(vid) ? vid : crypto.randomUUID();
    const headers = new Headers(req.headers);
    headers.set("x-cp-visitor", visitor);
    const res = NextResponse.next({ request: { headers } });
    const opts = { httpOnly: true, sameSite: "lax" as const, secure: req.nextUrl.protocol === "https:", path: "/", maxAge: REF_COOKIE_MAX_AGE };
    const entries = withClick(parseRefCookie(req.cookies.get(REF_COOKIE)?.value), offering, ref, Math.floor(Date.now() / 1000));
    res.cookies.set(REF_COOKIE, serializeRefCookie(entries), opts);
    if (visitor !== vid) res.cookies.set(VISITOR_COOKIE, visitor, opts);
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
