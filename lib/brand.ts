/**
 * ActivePress brand (#73 follow-up): the platform's name, tagline and mark. Sources and generated
 * icons: brand/*.svg, app/icon.svg, app/favicon.ico, app/apple-icon.png, public/icon-*.png,
 * app/opengraph-image.png. Author sites (e.g. invest4every1) keep their own name; their pages say
 * "Powered by ActivePress".
 */
export const PLATFORM_NAME = "ActivePress";
export const PLATFORM_TAGLINE = "Publish interactive courses, pages and lessons";
export const PLATFORM_DOMAIN = "activepress.app";
/** The platform's address. activepress.net, activepress.dev and the www variants redirect here (308). */
export const PLATFORM_URL = `https://${PLATFORM_DOMAIN}`;
/** This deployment's address without a trailing slash, for absolute links (SITE_URL, else the platform's). */
export function platformOrigin(): string {
  return (process.env.SITE_URL || PLATFORM_URL).replace(/\/+$/, "");
}
/** Contact address on the privacy and terms pages (forwarded by the owner, e.g. Cloudflare Email Routing). */
export const PLATFORM_CONTACT_EMAIL = `privacy@${PLATFORM_DOMAIN}`;
/** Default support address: replies to student emails, and the contact on the no-access page. */
export const PLATFORM_SUPPORT_EMAIL = `support@${PLATFORM_DOMAIN}`;

/** The simplified mark (the favicon), for generated images. */
export const PLATFORM_MARK_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><rect width=\"512\" height=\"512\" rx=\"120\" fill=\"#f7f0e3\"/><path d=\"M85.5 400.0 L203.1 89.2 L287.1 89.2 L404.7 400.0 L320.7 400.0 L299.7 339.1 L190.5 339.1 L169.5 400.0 Z M211.5 276.1 L278.7 276.1 L245.1 175.3 Z\" transform=\"translate(46 38)\" fill=\"#1d4ed8\" fill-rule=\"evenodd\"/><path d=\"M85.5 400.0 L203.1 89.2 L287.1 89.2 L404.7 400.0 L320.7 400.0 L299.7 339.1 L190.5 339.1 L169.5 400.0 Z M211.5 276.1 L278.7 276.1 L245.1 175.3 Z\" fill=\"#15151a\" fill-rule=\"evenodd\"/></svg>";

export function platformMarkDataUri(): string {
  return `data:image/svg+xml;base64,${Buffer.from(PLATFORM_MARK_SVG).toString("base64")}`;
}
