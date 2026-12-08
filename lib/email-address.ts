/**
 * A strict email address for places where an address from a visitor or from storage ends up in a
 * link or a header (lib/contact.ts, `mailto:` links in the admin). No imports: browser code may use it.
 *
 * Only `local@domain`: the local part is letters, digits and `. _ + -`; the domain is dot-separated
 * labels of letters, digits and `-`, ending in a letter TLD. So no `?`, `&`, `%`, `/`, `#`, `\`,
 * spaces, quotes, commas, angle brackets or control characters, and exactly one `@`: nothing that a
 * `mailto:` URL or a mail header could read as more recipients, headers or a subject.
 */
const STRICT_EMAIL_RE = /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

export function isStrictEmail(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 254) return false;
  if (!STRICT_EMAIL_RE.test(v)) return false;
  return v.indexOf("@") <= 64;
}

/**
 * A `mailto:` href for one address, or null when it isn't a strict address (render it as text then).
 * The address goes in as the address part (each side percent-encoded), the subject and body only as
 * encoded query values.
 */
export function mailtoHref(address: unknown, opts: { subject?: string; body?: string } = {}): string | null {
  if (!isStrictEmail(address)) return null;
  const at = address.lastIndexOf("@");
  const to = `${encodeURIComponent(address.slice(0, at))}@${encodeURIComponent(address.slice(at + 1))}`;
  const query = [
    ...(opts.subject !== undefined ? [`subject=${encodeURIComponent(opts.subject)}`] : []),
    ...(opts.body !== undefined ? [`body=${encodeURIComponent(opts.body)}`] : []),
  ];
  return `mailto:${to}${query.length ? `?${query.join("&")}` : ""}`;
}
