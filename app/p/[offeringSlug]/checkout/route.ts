import { auth, clerkClient } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { canAccessOfferingNow, getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { buildCheckoutSessionParams } from "@/lib/checkout";
import { parseCodesInput } from "@/lib/discounts";
import { quoteForBuyer } from "@/lib/discounts-load";
import { customerOfOffering } from "@/lib/content-roots";
import { isPublicOfferingLanding, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { stripeCheckoutConfigured, stripeClient } from "@/lib/stripe";
import { REF_COOKIE } from "@/lib/referrals";
import { loadReferralSettings, referralDiscountRule, referrerForPurchase, syncReferralProfile } from "@/lib/referral-profile";

/**
 * "Pay & enroll" (a form POST from /p/<slug>): creates a Stripe Checkout Session for the signed-in
 * user and redirects to it. Signed-out visitors are sent to sign in first and come back to the page.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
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

  const email = await getCurrentUserEmail();
  if (!email) return back("no-email");
  // An editor previewing as a student or visitor sees the real button but can't pay by accident.
  if (await viewAsFor(email, offeringSlug)) return back("preview");
  // Includes the post-payment grant: a buyer who just paid (record not deployed yet) and resubmits
  // the still-open page is sent to the class, not to a second checkout.
  if (await canAccessOfferingNow(email, offeringSlug)) {
    return NextResponse.redirect(new URL(`/offerings/${offeringSlug}`, origin), 303);
  }

  // The price is computed here, on the server, from the private discount rules and the codes the
  // buyer entered; nothing from the form decides the amount.
  const codes = parseCodesInput((await request.formData().catch(() => null))?.getAll("codes") ?? []);
  // The referrer first: a referred buyer gets the referral discount (rewards.referred), under the
  // same limits as the other discounts.
  const referredBy = await referrerFor(request, { customer, offeringSlug, userId, email });
  let quote;
  try {
    const referral = referredBy ? referralDiscountRule(loadReferralSettings(customer), offeringSlug) : null;
    quote = quoteForBuyer(offeringSlug, offering, email, codes, Date.now(), referral ? [referral] : []) ?? undefined;
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: discounts: ${e instanceof Error ? e.message : String(e)}`);
    return back("unavailable");
  }
  if (quote?.invalidCodes.length) return back("code");

  try {
    const session = await stripe.checkout.sessions.create(
      buildCheckoutSessionParams({ offeringSlug, offering, customer, userId, email, origin, quote, referredBy })
    );
    if (!session.url) return back("unavailable");
    return NextResponse.redirect(session.url, 303);
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
    return back("unavailable");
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
    return await referrerForPurchase(buyer.customer, buyer.offeringSlug, { userId: buyer.userId, email: buyer.email, createdAtMs: user.createdAt, referrals });
  } catch {
    return null; // Clerk unreachable: no credit
  }
}
