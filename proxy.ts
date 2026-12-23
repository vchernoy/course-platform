import { logicalRequestPath } from "@/lib/site-mount";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  landingOffering,
  parseRefCookie,
  referralLandingKey,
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
import { isSignedOutSitePath, signedOutSitePath } from "@/lib/site-cache-route";

// Referral links (#24; lib/referral-attribution.ts): /p/<course>?ref=<code> adds the click to the
// cookie (first and last per course), each click signed with its time so it can't be backdated.
// A link to a course's sales page on a site, /s/<site>[/<page>]?ref=<code>&c=<course>, is kept
// under `<site>/<page>:<course>` (signed); it counts only while that page is still that course's
// sales page (lib/referral-sales-page.ts). A site page link without `c` records nothing.
// The code's own signature, and that the course exists and has a landing page, are checked when the
// clicks are read (lib/referral-profile.ts), not here. An anonymous browser id (for unique-visitor counts) goes to the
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
  if (isSignedOutSitePath(req.nextUrl.pathname)) {
    return new NextResponse("Not found", { status: 404 });
  }
  // Use the original site/page identity for access, referrals, and the signed-out cache.
  // The browser stays on the public URL. Keep visitor header sanitization on every rewrite.
  const logicalPath = logicalRequestPath(req.nextUrl.pathname);
  const forward = (headers?: Headers) => {
    const init = headers ? { request: { headers } } : undefined;
    if (logicalPath === req.nextUrl.pathname) return NextResponse.next(init);
    const url = req.nextUrl.clone();
    url.pathname = logicalPath;
    return NextResponse.rewrite(url, init);
  };
  const ref = req.nextUrl.searchParams.get("ref");
  const offering = landingOffering(req.nextUrl.pathname);
  const clickKey = ref ? referralLandingKey(logicalPath, req.nextUrl.searchParams.get("c")) : null;
  const secret = referralSecret();
  if (ref && clickKey && secret && REF_CODE_RE.test(ref)) {
    const vid = req.cookies.get(VISITOR_COOKIE)?.value;
    const visitor = vid && /^[0-9a-f-]{36}$/.test(vid) ? vid : crypto.randomUUID();
    const headers = new Headers(req.headers);
    headers.set("x-cp-visitor", visitor);
    const res = forward(headers);
    const opts = { httpOnly: true, sameSite: "lax" as const, secure: req.nextUrl.protocol === "https:", path: "/", maxAge: REF_COOKIE_MAX_AGE };
    const touch = await signedTouch(secret, clickKey, ref, Math.floor(Date.now() / 1000));
    const entries = withClick(parseRefCookie(req.cookies.get(REF_COOKIE)?.value), clickKey, touch);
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
    const res = forward(headers);
    if (visitor !== vid) {
      res.cookies.set(VISITOR_COOKIE, visitor, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/", maxAge: REF_COOKIE_MAX_AGE });
    }
    return res;
  }
  // Site pages for signed-out readers (#257): one copy for all of them, kept by the CDN (app/s-anon),
  // instead of a server render per view. Signed-in readers and the links above render per request.
  const cachedSitePath = signedOutSitePath(req.method, logicalPath, req.nextUrl.searchParams);
  if (cachedSitePath && !(await auth()).userId) {
    const url = req.nextUrl.clone();
    url.pathname = cachedSitePath;
    return NextResponse.rewrite(url);
  }
  // Only this proxy sets the anonymous browser id (above): one sent by the client is dropped,
  // so a request can't count as another visitor (lib/referral-visit.ts, lib/code-link-visit.ts).
  if (req.headers.has("x-cp-visitor")) {
    const headers = new Headers(req.headers);
    headers.delete("x-cp-visitor");
    return forward(headers);
  }
  if (logicalPath !== req.nextUrl.pathname) return forward();
});

export const config = {
  matcher: [
    "/((?!.*\\..*|_next).*)",
    "/",
    "/(api|trpc)(.*)",
    // The RSS feed of a mounted site: the only path with a dot that is rewritten here (lib/site-mount.ts).
    "/s/:site/:section/feed.xml",
  ],
};
