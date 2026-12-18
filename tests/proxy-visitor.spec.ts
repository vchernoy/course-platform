import { NextRequest, type NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import proxy from "@/proxy";
import { parseRefCookie, REF_COOKIE, VISITOR_COOKIE } from "@/lib/referral-attribution";
import { referralCode } from "@/lib/referrals";

// Exercise the proxy callback on public landing pages without invoking Clerk.
vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (handler: unknown) => handler,
  createRouteMatcher: () => () => false,
}));
const run = proxy as unknown as (auth: null, request: NextRequest) => Promise<NextResponse | undefined>;

function visit(query: string, visitor?: string) {
  const req = new NextRequest("https://example.com/p/course" + query, {
    headers: { "x-cp-visitor": "client-value", "accept-language": "en" },
  });
  if (visitor) req.cookies.set(VISITOR_COOKIE, visitor);
  return run(null, req);
}

afterEach(() => vi.unstubAllEnvs());

describe("visitor request headers at the proxy", () => {
  it("forwards a new visitor and records a referral on the first visit", async () => {
    vi.stubEnv("REFERRAL_SECRET", "test-only");
    const code = referralCode("own:test-only", "user_RRRRRRRRRRRR");
    const res = await visit("?ref=" + code);
    const visitor = res?.cookies.get(VISITOR_COOKIE)?.value;
    expect(visitor).toMatch(/^[0-9a-f-]{36}$/);
    expect(res?.headers.get("x-middleware-request-x-cp-visitor")).toBe(visitor);
    expect(parseRefCookie(res?.cookies.get(REF_COOKIE)?.value)).toMatchObject([
      { offering: "course", first: { code }, last: { code } },
    ]);
  });

  it("reuses the visitor on a discount link without writing referral cookies", async () => {
    const visitor = "00000000-0000-4000-8000-000000000001";
    const res = await visit("?code=SPRING", visitor);
    expect(res?.headers.get("x-middleware-request-x-cp-visitor")).toBe(visitor);
    expect(res?.cookies.getAll()).toHaveLength(0);
  });

  it.each(["", "?code=SPRING&via=apply"])("drops the visitor header and forwards unrelated headers on ordinary visits (%s)", async (query) => {
    const res = await visit(query);
    expect(res?.headers.get("x-middleware-request-x-cp-visitor")).toBeNull();
    expect(res?.headers.get("x-middleware-request-accept-language")).toBe("en");
    expect(res?.cookies.getAll()).toHaveLength(0);
  });
});
