"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CONTACT_STATE_TEXT, CONTACT_WORDS } from "@/components/site/contact-words";
import { isContactState, MAX_CONTACT_MESSAGE, MAX_EMAIL, MAX_NAME, type ContactState } from "@/lib/contact-shared";
import { HONEYPOT_FIELD } from "@/lib/subscribe";

/**
 * The fields of `<ContactForm>`. Posts to /api/contact; with JavaScript the answer shows in place
 * (what was typed stays on an error), without it the page reloads with ?contact=<state>.
 */
export function ContactFormClient({
  site,
  page,
  offering,
  lang,
  email,
  button,
}: {
  site: string;
  page: string;
  offering?: string;
  lang: "en" | "ru";
  /** The signed-in visitor's verified email: shown, not editable (the server uses it). */
  email?: string;
  button?: string;
}) {
  const w = CONTACT_WORDS[lang];
  const fromUrl = useSearchParams()?.get("contact");
  const [state, setState] = useState<ContactState | null>(isContactState(fromUrl) ? fromUrl : null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    setBusy(true);
    let next: ContactState = "error";
    try {
      const res = await fetch("/api/contact", { method: "POST", body: new FormData(formEl), headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as { state?: unknown } | null;
      if (res.ok && isContactState(body?.state)) next = body.state;
    } catch {
      next = "error";
    }
    if (next === "ok") formEl.reset();
    setState(next);
    setBusy(false);
  }

  const input = "w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm";
  return (
    <form method="post" action="/api/contact" onSubmit={onSubmit} className="mt-3 space-y-3">
      <input type="hidden" name="site" value={site} />
      <input type="hidden" name="page" value={page} />
      {offering ? <input type="hidden" name="offering" value={offering} /> : null}
      {/* Invisible to people (and screen readers); bots fill it in. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Website <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <label className="block text-sm text-zinc-700">
        {w.name}
        <input type="text" name="name" maxLength={MAX_NAME} autoComplete="name" className={`mt-1 ${input}`} />
      </label>
      {email ? (
        <p className="text-sm text-zinc-700">
          {w.replyTo} <span className="font-medium">{email}</span>.
        </p>
      ) : (
        <label className="block text-sm text-zinc-700">
          {w.email}
          <input type="email" name="email" required maxLength={MAX_EMAIL} autoComplete="email" placeholder="you@example.com" className={`mt-1 ${input}`} />
        </label>
      )}
      <label className="block text-sm text-zinc-700">
        {w.message}
        <textarea name="message" required maxLength={MAX_CONTACT_MESSAGE} rows={5} className={`mt-1 ${input}`} />
      </label>
      <button type="submit" disabled={busy} className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60">
        {busy ? w.sending : (button ?? w.button)}
      </button>
      {state ? (
        <p role="status" data-contact-state={state} className={`text-sm ${state === "ok" ? "text-emerald-800" : "text-red-700"}`}>
          {CONTACT_STATE_TEXT[lang][state]}
        </p>
      ) : null}
    </form>
  );
}
