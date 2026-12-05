import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  landingOffering,
  parseRefCookie,
  REF_CODE_RE,
  referralSecret,
  signedTouch,
  REF_COOKIE,
  REF_COOKIE_MAX_AGE,
  serializeRefCookie,
  VISITOR_COOKIE,
  withClick,
} from "@/lib/referral-attribution";
import { isCodeLinkOpen } from "@/lib/code-link-via";

// Referral links (#24; lib/referral-attribution.ts): /p/<course>?ref=<code> adds the click to the
// cookie (first and last per course), each click signed with its time so it can't be backdated.
// The code's own signature is checked when the clicks move into the profile. An anonymous browser id (for unique-visitor counts) goes to the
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
  const secret = referralSecret();
  if (ref && offering && secret && REF_CODE_RE.test(ref)) {
    const vid = req.cookies.get(VISITOR_COOKIE)?.value;
    const visitor = vid && /^[0-9a-f-]{36}$/.test(vid) ? vid : crypto.randomUUID();
    const headers = new Headers(req.headers);
    headers.set("x-cp-visitor", visitor);
    const res = NextResponse.next({ request: { headers } });
    const opts = { httpOnly: true, sameSite: "lax" as const, secure: req.nextUrl.protocol === "https:", path: "/", maxAge: REF_COOKIE_MAX_AGE };
    const touch = await signedTouch(secret, offering, ref, Math.floor(Date.now() / 1000));
    const entries = withClick(parseRefCookie(req.cookies.get(REF_COOKIE)?.value), offering, touch);
    res.cookies.set(REF_COOKIE, serializeRefCookie(entries), opts);
    if (visitor !== vid) res.cookies.set(VISITOR_COOKIE, visitor, opts);
    return res;
  }
  // A discount-code link (lib/code-link-visit.ts): the same anonymous browser id, to count people.
  if (offering && req.nextUrl.searchParams.has("code") && isCodeLinkOpen(req.nextUrl.searchParams.get("via"))) {
    const vid = req.cookies.get(VISITOR_COOKIE)?.value;
    const visitor = vid && /^[0-9a-f-]{36}$/.test(vid) ? vid : crypto.randomUUID();
    const headers = new Headers(req.headers);
    headers.set("x-cp-visitor", visitor);
    const res = NextResponse.next({ request: { headers } });
    if (visitor !== vid) {
      res.cookies.set(VISITOR_COOKIE, visitor, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/", maxAge: REF_COOKIE_MAX_AGE });
    }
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
