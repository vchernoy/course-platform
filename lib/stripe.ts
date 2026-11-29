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
