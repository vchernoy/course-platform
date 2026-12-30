import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import PrivacyPage from "@/app/privacy/page";
import { NEWS_COOKIE_SECONDS } from "@/lib/checkout-return";
import { GRANT_TTL_SECONDS } from "@/lib/paid-access-grant";
import { REF_COOKIE, REF_COOKIE_MAX_AGE, VISITOR_COOKIE } from "@/lib/referral-attribution";

const text = renderToStaticMarkup(<PrivacyPage />)
  .replace(/<[^>]+>/g, "")
  .replace(/&#x27;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/\s+/g, " ");

const root = path.resolve(__dirname, "..");
const sources = ["lib", "app", "components"].flatMap((dir) =>
  (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => fs.readFileSync(path.join(root, dir, f), "utf8"))
);

/** What the page must say about each cookie the code names. A new cookie fails here until the page tells people about it. */
const COOKIES: Record<string, string> = {
  cp_ref: `the cookie ${REF_COOKIE} keeps for ${REF_COOKIE_MAX_AGE / 86_400} days`,
  cp_vid: `the cookie ${VISITOR_COOKIE}: a random number, kept for ${REF_COOKIE_MAX_AGE / 86_400} days`,
  cp_news: `remembers for ${NEWS_COOKIE_SECONDS / 60} minutes that you ticked the box`,
  cp_view_as: 'a cookie that remembers the "view as" mode',
};

/** The services personal data goes to, by the host the code calls. */
const SERVICES: Record<string, string> = {
  "api.github.com": "GitHub",
  "api.kit.com": "Kit",
  "api.resend.com": "Resend",
  "api.telegram.org": "Telegram",
  "api.zoom.us": "Zoom",
  "video.bunnycdn.com": "Bunny",
};

describe("the privacy page says what the code does", () => {
  it("describes every cookie the platform sets", () => {
    const named = new Set(sources.flatMap((s) => [...s.matchAll(/_COOKIE = "([^"]+)"/g)].map((m) => m[1]!)));
    expect([...named].sort()).toEqual(Object.keys(COOKIES).sort());
    for (const phrase of Object.values(COOKIES)) expect(text).toContain(phrase);
    expect(text).toContain(`access right after a payment, for up to ${GRANT_TTL_SECONDS / 3600} hours`);
  });

  it("names every service the server sends data to", () => {
    const hosts = new Set(sources.flatMap((s) => [...s.matchAll(/https:\/\/((?:api|video)\.[a-z0-9.-]+)/g)].map((m) => m[1]!)));
    expect([...hosts].sort()).toEqual(Object.keys(SERVICES).sort());
    const processors = text.slice(text.indexOf("Who processes it"), text.indexOf("How long we keep it"));
    for (const name of [...Object.values(SERVICES), "Clerk", "Stripe", "Vercel", "Upstash", "Cloudflare"]) expect(processors).toContain(`${name} (`);
  });

  it("doesn't say that a purchase alone puts a buyer on the mailing list", () => {
    expect(text).toContain("Buying a course doesn't add you by itself.");
    expect(text).not.toMatch(/when you buy a course, your email/);
  });

  it("says that page views are counted, and what stays after a deletion", () => {
    expect(text).toContain("Vercel Web Analytics");
    expect(text).not.toMatch(/no third-party analytics|tracking cookies/);
    expect(text).toContain("history keeps earlier versions");
  });
});
