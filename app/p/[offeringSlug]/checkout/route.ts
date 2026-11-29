import { auth } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { canAccessOfferingNow, getCurrentUserEmail } from "@/lib/authz";
import { buildCheckoutSessionParams } from "@/lib/checkout";
import { customerOfOffering } from "@/lib/content-roots";
import { isPublicOfferingLanding, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { stripeCheckoutConfigured, stripeClient } from "@/lib/stripe";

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
  // Includes the post-payment grant: a buyer who just paid (record not deployed yet) and resubmits
  // the still-open page is sent to the class, not to a second checkout.
  if (await canAccessOfferingNow(email, offeringSlug)) {
    return NextResponse.redirect(new URL(`/offerings/${offeringSlug}`, origin), 303);
  }

  try {
    const session = await stripe.checkout.sessions.create(
      buildCheckoutSessionParams({ offeringSlug, offering, customer, userId, email, origin })
    );
    if (!session.url) return back("unavailable");
    return NextResponse.redirect(session.url, 303);
  } catch (e) {
    console.error(`[checkout] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
    return back("unavailable");
  }
}
