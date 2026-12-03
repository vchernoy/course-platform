/**
 * Vercel's protection bypass as a cookie on the preview only: one request with the secret in the
 * query sets it, so no header can follow a redirect to Clerk or Stripe.
 */
test.beforeEach(async ({ page }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (!bypass || !env.base) return;
  const q = new URLSearchParams({ "x-vercel-protection-bypass": bypass, "x-vercel-set-bypass-cookie": "true" });
  const res = await page.request.get(`${new URL(env.base).origin}/?${q}`, { maxRedirects: 0 });
  expect(res.status(), "preview bypass").toBeLessThan(400);
  // APIRequestContext shares the page's cookie store, so the bypass cookie is now set for the preview.
});

import { expect, test, type Page } from "@playwright/test";
import Stripe from "stripe";

/**
 * #64: sign in as the QA account, pay for a test offering with Stripe's test card, check the class
 * opens, refund through the Stripe API and (when a records token is given) check both records land
 * in the users source. Sandbox only: the key must be a test key and the checkout a cs_test_ session.
 * See docs/e2e-stripe.md for the env it needs; without it the test is skipped.
 */
const env = {
  base: process.env.E2E_BASE_URL,
  offering: process.env.E2E_OFFERING_SLUG,
  email: process.env.E2E_QA_EMAIL,
  password: process.env.E2E_QA_PASSWORD,
  stripeKey: process.env.E2E_STRIPE_SECRET_KEY,
  recordsRepo: process.env.E2E_RECORDS_REPO, // owner/name of the users source the preview writes to
  recordsToken: process.env.E2E_RECORDS_TOKEN, // read-only contents token for that repo
};
const missing = (["base", "offering", "email", "password", "stripeKey"] as const).filter((k) => !env[k]);

test.skip(missing.length > 0, `e2e checkout env not set (${missing.join(", ")})`);

/** Never print the password, even in a failure message. */
function masked(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  return new Error(env.password ? msg.split(env.password).join("***") : msg);
}

async function signIn(page: Page) {
  await page.goto(`/sign-in?redirect_url=${encodeURIComponent(`/p/${env.offering}`)}`);
  await page.locator('input[name="identifier"]').fill(env.email!);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const password = page.locator('input[name="password"]');
  await password.waitFor();
  await password.fill(env.password!);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL((u) => u.pathname === `/p/${env.offering}`, { timeout: 60_000 });
}

/** Stripe's hosted Checkout with the 4242 test card. */
async function payWithTestCard(page: Page) {
  const card = page.locator("#cardNumber");
  const accordion = page.locator('[data-testid="card-accordion-item-button"]');
  await Promise.race([card.waitFor(), accordion.waitFor()]);
  if (!(await card.isVisible())) await accordion.click();
  await card.fill("4242 4242 4242 4242");
  await page.locator("#cardExpiry").fill("12 / 34");
  await page.locator("#cardCvc").fill("123");
  await page.locator("#billingName").fill("QA Test");
  const zip = page.locator("#billingPostalCode");
  if (await zip.isVisible().catch(() => false)) await zip.fill("10001");
  await page.locator('[data-testid="hosted-payment-submit-button"]').click();
}

async function recordExists(dir: "enrollments" | "refunds", session: string): Promise<boolean> {
  const now = new Date();
  const months = [now, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))].map((d) => d.toISOString().slice(0, 7));
  for (const m of months) {
    const r = await fetch(`https://api.github.com/repos/${env.recordsRepo}/contents/config/${dir}/${m}/${session}.yaml`, {
      headers: { authorization: `Bearer ${env.recordsToken}`, accept: "application/vnd.github+json" },
    });
    if (r.ok) return true;
  }
  return false;
}

/** The QA account's paid checkout of this run, when the return URL wasn't seen. */
async function findQaSession(stripe: Stripe, sinceSeconds: number): Promise<string | null> {
  const list = await stripe.checkout.sessions.list({ created: { gte: sinceSeconds }, limit: 20 });
  const hit = list.data.find((c) => c.metadata?.email?.toLowerCase() === env.email!.toLowerCase() && c.metadata?.offering === env.offering && c.payment_status === "paid");
  return hit?.id ?? null;
}

/**
 * Vercel's protection bypass as a cookie on the preview only: one request with the secret in the
 * query sets it (the page's request context shares its cookies), so no header can follow a redirect
 * to Clerk or Stripe.
 */
test.beforeEach(async ({ page }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (!bypass || !env.base) return;
  const q = new URLSearchParams({ "x-vercel-protection-bypass": bypass, "x-vercel-set-bypass-cookie": "true" });
  const res = await page.request.get(`${new URL(env.base).origin}/?${q}`, { maxRedirects: 0 });
  expect(res.status(), "preview bypass").toBeLessThan(400);
});

test("pay with the test card, get the class, refund", async ({ page }) => {
  expect(env.stripeKey!.startsWith("sk_test_") || env.stripeKey!.startsWith("rk_test_"), "E2E_STRIPE_SECRET_KEY must be a sandbox key").toBe(true);
  const stripe = new Stripe(env.stripeKey!);

  try {
    await signIn(page);
  } catch (e) {
    throw masked(e);
  }

  const pay = page.getByRole("button", { name: /^Pay & enroll/ });
  test.skip(!(await pay.isVisible().catch(() => false)), "The QA account already has this class (a previous run's refund not deployed yet), or checkout is closed.");

  // The return URL carries the session id; the return route then redirects to /thanks.
  let session: string | undefined;
  page.on("request", (req) => {
    const m = /\/checkout\/return\?session_id=(cs_[A-Za-z0-9_]+)/.exec(req.url());
    if (m) session = m[1];
  });

  const startedAt = Math.floor(Date.now() / 1000) - 60;
  await pay.click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  expect(page.url(), "the deployment must use Stripe sandbox keys").toContain("cs_test_");
  await payWithTestCard(page);

  // From here on a payment may exist: whatever fails below, refund it, so the QA account doesn't
  // keep the class and later runs don't skip.
  let refunded = false;
  const refund = async () => {
    const id = session ?? (await findQaSession(stripe, startedAt));
    if (!id || refunded) return null;
    const checkout = await stripe.checkout.sessions.retrieve(id);
    expect(checkout.livemode).toBe(false);
    const intent = typeof checkout.payment_intent === "string" ? checkout.payment_intent : checkout.payment_intent?.id;
    if (!intent || checkout.payment_status !== "paid") return null;
    await stripe.refunds.create({ payment_intent: intent });
    refunded = true;
    return id;
  };

  try {
    await page.waitForURL((u) => u.pathname === `/p/${env.offering}/thanks`, { timeout: 120_000 });
    expect(session, "return route saw the checkout session").toBeTruthy();
    await expect(page.getByRole("heading", { name: "You're enrolled!" })).toBeVisible();
    await page.getByRole("link", { name: "Open the class" }).click();
    await page.waitForURL((u) => u.pathname === `/offerings/${env.offering}`);
    // Something only the class overview has (an access-denied page at this URL has none).
    await expect(page.getByRole("heading", { name: "Lessons", level: 2 })).toBeVisible();

    if (env.recordsRepo && env.recordsToken) {
      await expect.poll(() => recordExists("enrollments", session!), { timeout: 120_000, intervals: [5_000] }).toBe(true);
    }
  } finally {
    await refund();
  }
  expect(refunded, "the payment was refunded").toBe(true);

  if (env.recordsRepo && env.recordsToken) {
    await expect.poll(() => recordExists("refunds", session!), { timeout: 120_000, intervals: [5_000] }).toBe(true);
  } else {
    test.info().annotations.push({ type: "note", description: "E2E_RECORDS_REPO/E2E_RECORDS_TOKEN not set: records not checked." });
  }
});
