import { auth, clerkClient } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { canAccessOfferingNow, getCurrentPerson, viewAsFor } from "@/lib/authz";
import { buildCheckoutSessionParams, recentPaymentFor } from "@/lib/checkout";
import { parseCodesInput } from "@/lib/discounts";
import { liveUses, markUse } from "@/lib/discount-live-uses";
import { quoteForBuyer } from "@/lib/discounts-load";
import { customerOfOffering } from "@/lib/content-roots";
import { logErrorText } from "@/lib/log-error";
import { isPublicOfferingLanding, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { stripeCheckoutConfigured, stripeClient, stripeWebhookSecret } from "@/lib/stripe";
import { isCreditId } from "@/lib/credits";
import { creditReserver, quoteWithFreeCredit, releaseCredit } from "@/lib/credit-reserve";
import { addDuration } from "@/lib/dates";
import type { Quote } from "@/lib/discounts";
import { writeCreditEnrollment } from "@/lib/enrollment-writer";
import { grantCookieName, GRANT_TTL_SECONDS, signGrant } from "@/lib/paid-access-grant";
import { normalizeEmail } from "@/lib/students";
import { REF_COOKIE } from "@/lib/referrals";
import { accountEmails } from "@/lib/verified-email";
import { welcomeCreditEnrollment } from "@/lib/credit-welcome";
import { recordZoomPayment } from "@/lib/zoom-join";
import { loadReferralSettings, referralDiscountRule, referrerForPurchase, syncReferralProfile } from "@/lib/referral-profile";
import { codesWorked, mayTryCodes, noteWrongCodes } from "@/lib/code-throttle";
import { checkoutThrottle, releaseCheckoutSlot } from "@/lib/checkout-throttle";
import { NEWS_COOKIE, NEWS_COOKIE_SECONDS, type CheckoutReturn } from "@/lib/checkout-return";

/**
 * "Pay & enroll" (a form POST from /p/<slug>): creates a Stripe Checkout Session for the signed-in
 * user and redirects to it. Signed-out visitors are sent to sign in first and come back to the page.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  const response = await checkout(request, offeringSlug);
  // Only an answer that sets the news box's cookie itself (backWithCodes) keeps a remembered tick: on
  // every other one an earlier try's cookie goes, so a box unticked since doesn't come back ticked.
  if (request.cookies.has(NEWS_COOKIE) && response instanceof NextResponse && !response.cookies.get(NEWS_COOKIE)) {
    response.cookies.set(NEWS_COOKIE, "", { path: `/p/${offeringSlug}`, maxAge: 0 });
  }
  return response;
}

async function checkout(request: NextRequest, offeringSlug: string): Promise<Response> {
  const origin = request.nextUrl.origin;
  const back = (reason?: string) =>
    NextResponse.redirect(new URL(`/p/${offeringSlug}${reason ? `?checkout=${reason}` : ""}`, origin), 303);

  if (!isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  // Only our own pages may start a checkout (forms post with an Origin header).
  const from = request.headers.get("origin");
  if (from && from !== origin) return new Response("Forbidden", { status: 403 });

  const { userId } = await auth();
  if (!userId) {
    return NextResponse.redirect(new URL(`/sign-in?redirect_url=${encodeURIComponent(`/p/${offeringSlug}`)}`, origin), 303);
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (!isPublicOfferingLanding(offering)) return new Response("Not found", { status: 404 });
  if (offering.enrollment?.status !== "open" || offering.enrollment.amount === undefined) return back("closed");

  const customer = customerOfOffering(offeringSlug);
  const stripe = stripeClient();
  if (!customer || !stripe || !stripeCheckoutConfigured() || !enrollmentsWritable(customer)) return back("unavailable");

  const { email, name } = await getCurrentPerson();
  if (!email) return back("no-email");
  // An editor previewing as a student or visitor sees the real button but can't pay by accident.
  if (await viewAsFor(email, offeringSlug)) return back("preview");
  // Includes the post-payment grant: a buyer who just paid (record not deployed yet) and resubmits
  // the still-open page is sent to the class, not to a second checkout.
  if (await canAccessOfferingNow(email, offeringSlug)) {
    return NextResponse.redirect(new URL(`/offerings/${offeringSlug}`, origin), 303);
  }
  // Paid in the last day, but the record isn't deployed yet (another device, no grant cookie there):
  // no second payment. If Stripe can't be asked, checkout goes on as before.
  try {
    const search = async (query: string) =>
      (await stripe.paymentIntents.search({ query, limit: 10, expand: ["data.latest_charge"] })).data.map((pi) => ({
        created: pi.created,
        refunded: typeof pi.latest_charge === "object" && pi.latest_charge !== null && pi.latest_charge.refunded,
      }));
    if (await recentPaymentFor(search, userId, offeringSlug)) return back("already-paid");
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: payment search: ${logErrorText(e)}`);
  }

  // The price is computed here, on the server, from the private discount rules and the codes the
  // buyer entered; nothing from the form decides the amount. The price the page showed is only
  // compared with it: a buyer is never sent to pay more than they saw.
  const form = await request.formData().catch(() => null);
  const codes = parseCodesInput(form?.getAll("codes") ?? []);
  const shownField = form?.get("shown");
  const shown = typeof shownField === "string" && /^\d{1,12}$/.test(shownField) ? Number(shownField) : null;
  // The buyer's own unticked-by-default box: consent to the mailing list. Nothing else adds them to it.
  const newsOptIn = form?.get("news") === "1";
  // Back to the page with the codes that still work applied, so it shows the price as it is now, and
  // the box as the buyer left it.
  const backWithCodes = (reason: CheckoutReturn, working: readonly string[]) => {
    const query = new URLSearchParams([["checkout", reason], ...working.map((c) => ["code", c]), ...(working.length ? [["via", "apply"]] : [])]);
    const response = NextResponse.redirect(new URL(`/p/${offeringSlug}?${query}`, origin), 303);
    response.cookies.set(NEWS_COOKIE, newsOptIn ? userId : "", {
      httpOnly: true,
      secure: origin.startsWith("https:"),
      sameSite: "lax",
      path: `/p/${offeringSlug}`,
      maxAge: newsOptIn ? NEWS_COOKIE_SECONDS : 0,
    });
    return response;
  };
  // The referrer first: a referred buyer gets the referral discount (rewards.referred), under the
  // same limits as the other discounts.
  const referredBy = await referrerFor(request, { customer, offeringSlug, userId, email });
  // A credit is held for this user and course while they pay (or enroll), so it can't go to another
  // checkout before this one's record is deployed. One held by another checkout of theirs is
  // skipped for the next best credit.
  let quote;
  try {
    const referral = referredBy ? referralDiscountRule(loadReferralSettings(customer), offeringSlug) : null;
    // Codes first: a mistyped code sends the buyer back without holding their credit. Too many codes
    // that didn't work in the last hour: not checked at all (lib/code-throttle.ts).
    const may = await mayTryCodes(userId, codes);
    if (!may) return back(may === null ? "unavailable" : "code-limit");
    const now = Date.now();
    const live = await liveUses(customer, offeringSlug, codes);
    const quoteFor = (excluded: ReadonlySet<string>) => quoteForBuyer(offeringSlug, offering, email, codes, now, referral ? [referral] : [], excluded, live);
    const invalid = quoteFor(new Set())?.invalidCodes ?? [];
    await codesWorked(userId, codes.filter((c) => !invalid.includes(c)));
    if (invalid.length) {
      await noteWrongCodes(offeringSlug, userId, invalid);
      return backWithCodes("code-ended", codes.filter((c) => !invalid.includes(c)));
    }
    const reserve = creditReserver();
    const held = await quoteWithFreeCredit(quoteFor, isCreditId, async (id) => !reserve || (await reserve(id, `${userId}|${offeringSlug}`)));
    if (held.heldElsewhere) return back("credit-used");
    quote = held.quote ?? undefined;
    // Without Redis, quoteForBuyer only uses a credit that covers the whole price (write-once below).
    if (!reserve && quote?.applied.some((a) => isCreditId(a.id)) && quote.totalMinor > 0) return back("unavailable");
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: discounts: ${logErrorText(e)}`);
    return back("unavailable");
  }
  // No checkout came of it: the credit's hold ends, so another checkout of theirs can use it. Not when
  // an earlier try made the hold: its Stripe page may still be open (lib/credit-reserve.ts).
  const heldCredit = quote?.applied.map((a) => a.id).find(isCreditId);
  const failed = async (reason: string, response = back(reason)) => {
    if (heldCredit) await releaseCredit(heldCredit, `${userId}|${offeringSlug}`);
    return response;
  };
  if (quote?.invalidCodes.length) return failed("code");
  // An automatic discount or a credit the page showed is gone: say so first, whatever the reason.
  if (quote && shown !== null && quote.totalMinor > shown) return failed("price-changed", backWithCodes("price-changed", codes));
  // A credit covers the whole price: no payment, the credit's redemption is the enrollment.
  if (quote && quote.totalMinor === 0) return enrollWithCredit(request, { customer, offeringSlug, offering, userId, email, name, quote, newsOptIn });

  // At most a few Checkout Sessions per user in a short while (lib/checkout-throttle.ts); a try that
  // doesn't end in a session gives its slot back, so pressing "Pay" again after a failure works.
  const slot = await checkoutThrottle(userId);
  if (slot.result !== "ok") return failed(slot.result === "limit" ? "rate-limit" : "unavailable");
  const giveBackSlot = async (reason: string) => {
    await releaseCheckoutSlot(slot.slot);
    return failed(reason);
  };
  try {
    const session = await stripe.checkout.sessions.create(
      buildCheckoutSessionParams({ offeringSlug, offering, customer, userId, email, origin, quote, referredBy, newsOptIn })
    );
    if (!session.url) return giveBackSlot("unavailable");
    return NextResponse.redirect(session.url, 303);
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: ${logErrorText(e)}`);
    return giveBackSlot("unavailable");
  }
}

/**
 * The referrer of this purchase (#24): the browser's clicks are moved into the buyer's profile
 * first, then the counting click decides (lib/referral-profile.ts). Never blocks checkout.
 */
async function referrerFor(
  request: NextRequest,
  buyer: { customer: string; offeringSlug: string; userId: string; email: string }
): Promise<string | null> {
  try {
    const user = await (await clerkClient()).users.getUser(buyer.userId);
    const referrals = await syncReferralProfile(user, request.cookies.get(REF_COOKIE)?.value);
    return await referrerForPurchase(buyer.customer, buyer.offeringSlug, { userId: buyer.userId, email: buyer.email, otherEmails: accountEmails(user), createdAtMs: user.createdAt, referrals });
  } catch {
    return null; // Clerk unreachable: no credit
  }
}

/**
 * Enrolls with a credit that covers the price (lib/credits.ts): writes the redemption (write-once per
 * credit, so it is used once), then gives the same short access grant as a payment until the
 * record is deployed.
 */
async function enrollWithCredit(
  request: NextRequest,
  input: { customer: string; offeringSlug: string; offering: OfferingMeta; userId: string; email: string; name?: string; quote: Quote; newsOptIn: boolean }
): Promise<Response> {
  const { customer, offeringSlug, offering, userId, email, name, quote, newsOptIn } = input;
  const origin = request.nextUrl.origin;
  const back = (reason: string) => NextResponse.redirect(new URL(`/p/${offeringSlug}?checkout=${reason}`, origin), 303);
  const creditId = quote.applied.map((a) => a.id).find(isCreditId);
  const secret = stripeWebhookSecret();
  if (!creditId || !secret) return back("unavailable");
  const now = new Date();
  const course = offering.access?.course;
  const until = course ? addDuration(now.toISOString().slice(0, 10), course) : undefined;
  let written;
  try {
    written = await writeCreditEnrollment(customer, {
      creditId,
      email: normalizeEmail(email),
      ...(name ? { name } : {}),
      userId,
      offering: offeringSlug,
      enrolledAt: now.toISOString(),
      ...(until ? { until } : {}),
      // Other discounts that applied count as used, as on a paid record.
      ...(quote.applied.some((a) => !isCreditId(a.id)) ? { discounts: quote.applied.map((a) => a.id).filter((id) => !isCreditId(id)) } : {}),
      ...(newsOptIn ? { newsOptIn: true as const } : {}),
      source: "credit",
    });
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: credit enrollment: ${logErrorText(e)}`);
    await releaseCredit(creditId, `${userId}|${offeringSlug}`);
    return back("unavailable");
  }
  if (written === "exists") return back("credit-used");
  // Their limits count this enrollment from now on; the credit's id names it, as its record does.
  await markUse(customer, { checkout: creditId, email, discounts: quote.applied.map((a) => a.id) });
  // Like a paid checkout's webhook: the new enrollment stands against an earlier refund's Zoom block
  // at once, before the credit enrollment file deploys (#68). Best effort: access itself is granted.
  await recordZoomPayment(userId, offeringSlug, "paid", creditId).catch((e) =>
    console.error(`[checkout] ${offeringSlug}: zoom state: ${logErrorText(e)}`)
  );
  // As for a paid buyer: the welcome email, and the mailing list only if they asked (best effort).
  await welcomeCreditEnrollment({
    customer,
    email: normalizeEmail(email),
    ...(name ? { name } : {}),
    offering: offeringSlug,
    ...(until ? { until } : {}),
    newsOptIn,
    siteOrigin: origin,
  });
  const nowSec = Math.floor(now.getTime() / 1000);
  const expires = nowSec + GRANT_TTL_SECONDS;
  const response = NextResponse.redirect(new URL(`/p/${offeringSlug}/thanks?status=enrolled`, origin), 303);
  response.cookies.set(grantCookieName(offeringSlug), signGrant(secret, offeringSlug, userId, expires, creditId), {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "lax",
    path: "/",
    maxAge: GRANT_TTL_SECONDS,
  });
  return response;
}
