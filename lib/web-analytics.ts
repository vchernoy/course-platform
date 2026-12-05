/**
 * Vercel Web Analytics (page views, referrers, countries; no cookies, no personal data), added as a
 * plain script so no extra package is needed: `/_vercel/insights/script.js` is served by Vercel once
 * Analytics is enabled for the project (Vercel → the project → Analytics → Enable). Until then, and
 * outside production, nothing is loaded.
 *
 * Before an event is sent, `analyticsBeforeSend` drops private pages (admin, sign-in, API) and
 * removes every query parameter except discount codes and utm_* tags, so personal links
 * (`?ref=…`, sign-in redirects) never reach the analytics.
 */

type AnalyticsEvent = { type: string; url: string };

/** Sent to the browser as source text: self-contained, no imports or outer variables. */
export function analyticsBeforeSend(event: AnalyticsEvent): AnalyticsEvent | null {
  try {
    const url = new URL(event.url);
    if (/^\/(admin|sign-in|sign-up|api)(\/|$)/.test(url.pathname)) return null;
    for (const name of [...url.searchParams.keys()]) {
      if (!/^(code|utm_(source|medium|campaign|content|term))$/.test(name)) url.searchParams.delete(name);
    }
    url.hash = "";
    return { ...event, url: url.toString() };
  } catch {
    return null;
  }
}

/** Inline boot: the queue Vercel's script reads, with the filter above. */
export const ANALYTICS_BOOT_SCRIPT =
  "window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};" +
  `window.va("beforeSend",${analyticsBeforeSend.toString()});`;

/** Load analytics only on the production deployment. */
export function webAnalyticsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production" && env.WEB_ANALYTICS !== "off";
}
