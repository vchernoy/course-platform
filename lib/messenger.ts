/**
 * A Facebook Messenger link offered next to the contact form and the Help page (`messenger:` in
 * site.yaml / offering.yaml), so people can pick that channel instead of email. Only Messenger
 * links are accepted, so a typo can't put an arbitrary link on every page.
 */
const NAME = /^[A-Za-z0-9.]{1,64}$/;
const REF = /^[A-Za-z0-9_-]{1,64}$/;

/** `m.me/<page>` or `https://m.me/<page>`, optionally `?ref=<word>`, as a full https URL; null otherwise. */
export function parseMessengerLink(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname.toLowerCase() !== "m.me" || url.username || url.password || url.port || url.hash) return null;
  const name = url.pathname.replace(/^\/+|\/+$/g, "");
  if (!NAME.test(name)) return null;
  const keys = [...url.searchParams.keys()];
  if (keys.some((k) => k !== "ref") || keys.length > 1) return null;
  const ref = url.searchParams.get("ref");
  if (ref !== null && !REF.test(ref)) return null;
  return `https://m.me/${name}${ref ? `?ref=${ref}` : ""}`;
}

export const MESSENGER_ERROR = '"messenger" must be a Messenger link like m.me/YourPage or m.me/YourPage?ref=Support';
