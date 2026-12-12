import { auth } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { platformCheckoutMetadata } from "@/lib/checkout";
import { grantCookieName, grantExpiresAt, signGrant } from "@/lib/paid-access-grant";
import { isSafeSlug } from "@/lib/slug";
import { stripeClient, stripeWebhookSecret } from "@/lib/stripe";

/**
 * Stripe's success_url. Confirms with Stripe that this checkout was ours, for this offering and this
 * signed-in user, and paid; then sets a short-lived signed cookie so the buyer can open the course
 * right away, before the deploy that publishes their enrollment record. The record itself is written
 * by the webhook, never here.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  const origin = request.nextUrl.origin;
  if (!isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  const thanks = (status: string) => NextResponse.redirect(new URL(`/p/${offeringSlug}/thanks?status=${status}`, origin), 303);

  const sessionId = request.nextUrl.searchParams.get("session_id") ?? "";
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sessionId)) return thanks("unknown");

  const { userId } = await auth();
  if (!userId) {
    const here = `/p/${offeringSlug}/checkout/return?session_id=${sessionId}`;
    return NextResponse.redirect(new URL(`/sign-in?redirect_url=${encodeURIComponent(here)}`, origin), 303);
  }

  const stripe = stripeClient();
  const secret = stripeWebhookSecret();
  if (!stripe || !secret) return thanks("unknown");

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch {
    return thanks("unknown");
  }
  const meta = platformCheckoutMetadata(session);
  if (!meta || meta.offering !== offeringSlug || meta.userId !== userId || session.client_reference_id !== userId) {
    return thanks("unknown");
  }
  if (session.payment_status !== "paid") return thanks("processing");

  // The grant window is fixed from the checkout's creation, not from this visit: reopening a saved
  // return URL later never grants (or extends) access. By then the enrollment record is live.
  const now = Math.floor(Date.now() / 1000);
  const expires = grantExpiresAt(session.created);
  const response = thanks("enrolled");
  if (expires <= now) return response;
  response.cookies.set(grantCookieName(offeringSlug), signGrant(secret, offeringSlug, userId, expires, sessionId), {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "lax",
    path: "/",
    maxAge: expires - now,
  });
  return response;
}
