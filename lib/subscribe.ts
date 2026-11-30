/** Shared bits of the "Notify me about new classes" form (#62 follow-up, Kit). */
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export function validSubscriberEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

/** Field bots fill and people never see. */
export const HONEYPOT_FIELD = "website";

/** Back to a same-site path with ?subscribed=<state>; anything else goes to the home page. */
export function subscribeReturnPath(raw: unknown, state: "ok" | "invalid" | "error"): string {
  const path = typeof raw === "string" && /^\/(?![/\\])[^\s]*$/.test(raw) ? raw : "/";
  const [base, hash] = path.split("#", 2) as [string, string?];
  const url = new URL(base, "https://x.invalid");
  url.searchParams.set("subscribed", state);
  return `${url.pathname}${url.search}${hash ? `#${hash}` : ""}`;
}
