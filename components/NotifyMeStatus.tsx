"use client";

import { useSearchParams } from "next/navigation";

const TEXT: Record<string, { text: string; className: string }> = {
  ok: { text: "Thank you! We'll email you when the next class is announced.", className: "text-emerald-800" },
  invalid: { text: "That email address doesn't look right. Please check it and try again.", className: "text-red-700" },
  inactive: {
    text: "This email unsubscribed from our emails earlier, so we can't add it back from here. Write to us and we'll restore it.",
    className: "text-amber-800",
  },
  error: { text: "Sorry, we couldn't save that right now. Please try again later.", className: "text-red-700" },
};

/** The result of the last "Notify me" submit (?subscribed=ok|invalid|error), read in the browser. */
export function NotifyMeStatus() {
  const state = useSearchParams()?.get("subscribed");
  const t = state ? TEXT[state] : undefined;
  return t ? (
    <p role="status" className={`mt-2 text-sm ${t.className}`} data-subscribed={state}>
      {t.text}
    </p>
  ) : null;
}
