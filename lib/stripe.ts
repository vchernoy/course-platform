import Stripe from "stripe";

/**
 * Stripe for the platform's own checkout (#21). Configure in Vercel (never in a repository):
 * - STRIPE_SECRET_KEY: a restricted key with Checkout Sessions: Write (rk_test_… in a sandbox);
 * - STRIPE_WEBHOOK_SECRET: the signing secret (whsec_…) of /api/stripe/webhook.
 * Both missing means "payments not configured": the course page says so instead of failing.
 */

/** Tag on every checkout we create; the webhook ignores everything else (e.g. other integrations). */
export const CHECKOUT_SOURCE = "course-platform";

let client: Stripe | null = null;

export function stripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  client ??= new Stripe(key, { appInfo: { name: "course-platform" } });
  return client;
}

export function stripeWebhookSecret(): string | null {
  return process.env.STRIPE_WEBHOOK_SECRET?.trim() || null;
}

export function stripeCheckoutConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim() && stripeWebhookSecret());
}

/**
 * Whether the configured secret key is for live or test mode, from its prefix (sk_/rk_ + live|test);
 * null when there is no key or its prefix is not recognised.
 */
export function stripeKeyMode(key: string | undefined = process.env.STRIPE_SECRET_KEY): "live" | "test" | null {
  const m = /^(?:sk|rk)_(live|test)_/.exec(key?.trim() ?? "");
  return m ? (m[1] as "live" | "test") : null;
}

/**
 * True when an event belongs to the same Stripe mode as the configured key. Events of the other mode
 * (e.g. a sandbox endpoint pointed at a live deployment) are not ours to act on. With a key whose mode
 * can't be told from its prefix, events are let through as before: a real payment must never be dropped.
 */
export function eventMatchesKeyMode(event: { livemode?: boolean }, key: string | undefined = process.env.STRIPE_SECRET_KEY): boolean {
  const mode = stripeKeyMode(key);
  return mode === null || event.livemode === (mode === "live");
}
