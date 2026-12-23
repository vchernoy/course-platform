/**
 * The site's full Content-Security-Policy, sent as `Content-Security-Policy-Report-Only`
 * (next.config.ts): browsers write what it would block to the console and block nothing. The only
 * enforced rule is `frame-ancestors`, in its own header. No reporting endpoint, so visitors' browsers
 * send nothing; the browser tests (tests/browser/csp.pw.ts) and a look at the console find a missing
 * source before the policy is ever enforced.
 *
 * What the site loads:
 * - Clerk (sign-in): its own host, from the publishable key, so a Preview gets its own; plus the
 *   hosts of its bot protection, the same as in Clerk's own middleware (@clerk/nextjs
 *   content-security-policy.js), and a `blob:` worker. A development instance also sends telemetry.
 * - Video players in iframes (components/mdx/VideoPlayer.tsx).
 * - Images: authors may use any https address.
 * - Stripe: no script. The Pay form posts here and is redirected to Stripe's checkout, and some
 *   browsers apply `form-action` to redirects.
 * - Admin pages only: Bunny's upload host, where the browser sends a recording (docs/video-bunny.md).
 * - Everything else (fonts, styles, calculators, Vercel Analytics) from this site. Inline scripts
 *   and styles are used by Next.js and the pages.
 */
type Env = Record<string, string | undefined>;

const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i;
const BOT_CHECK = "https://challenges.cloudflare.com";
const CLERK_PROTECT = "https://*.protect.clerk.com";

/** Where VideoPlayer's iframes may come from; Cloudflare Stream also from the customer's own host, when set. */
export function videoFrameHosts(env: Env = process.env): string[] {
  const stream = env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER?.trim();
  return [
    "https://player.mediadelivery.net",
    "https://www.youtube-nocookie.com",
    "https://player.vimeo.com",
    "https://iframe.videodelivery.net",
    ...(stream && HOST_RE.test(stream) ? [`https://${stream}`] : []),
  ];
}

/** Clerk's host for this key (`pk_live_<base64 of "host$">`); null without a readable key. */
export function clerkHost(publishableKey: string | undefined): string | null {
  const encoded = /^pk_(?:live|test)_([A-Za-z0-9+/=]+)$/.exec(publishableKey?.trim() ?? "")?.[1];
  if (!encoded) return null;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const host = decoded.endsWith("$") ? decoded.slice(0, -1) : "";
  return HOST_RE.test(host) ? host : null;
}

/** Where components/admin/RecordingUploads.tsx sends the file. */
export const RECORDING_UPLOAD_ORIGIN = "https://video.bunnycdn.com";

export function reportOnlyPolicy(env: Env = process.env, page: { admin?: boolean } = {}): string {
  const key = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const host = clerkHost(key);
  const clerk = host ? [`https://${host}`] : [];
  const telemetry = key?.trim().startsWith("pk_test_") ? ["https://clerk-telemetry.com"] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // React's development build evaluates code for its error overlay.
    "script-src": ["'self'", "'unsafe-inline'", ...(env.NODE_ENV === "development" ? ["'unsafe-eval'"] : []), ...clerk, BOT_CHECK, CLERK_PROTECT],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...clerk, `${CLERK_PROTECT}:*`, ...telemetry, ...(page.admin ? [RECORDING_UPLOAD_ORIGIN] : [])],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'self'", ...videoFrameHosts(env), BOT_CHECK, CLERK_PROTECT],
    "form-action": ["'self'", "https://checkout.stripe.com"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "frame-ancestors": ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}
