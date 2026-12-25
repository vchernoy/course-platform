/**
 * What the course page needs to know when checkout sends a buyer back to it because the price they saw
 * is gone (POST /p/<slug>/checkout), with a note that the price on the page is up to date.
 */
export type CheckoutReturn = "code-ended" | "price-changed";

export function isCheckoutReturn(reason: unknown): reason is CheckoutReturn {
  return reason === "code-ended" || reason === "price-changed";
}

/**
 * Keeps the "email me about future classes" box ticked on such a return. A short-lived cookie holding
 * the buyer's user id, set only when they sent the box ticked: not part of the address, where a shared
 * link would tick the box for someone who didn't.
 */
export const NEWS_COOKIE = "cp_news";
export const NEWS_COOKIE_SECONDS = 10 * 60;
