"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CONTACT_STATE_TEXT, CONTACT_WORDS } from "@/components/site/contact-words";
import { isContactState, MAX_CONTACT_MESSAGE, MAX_EMAIL, MAX_NAME, type ContactState } from "@/lib/contact-shared";
import { HONEYPOT_FIELD } from "@/lib/subscribe";
import { Say } from "@/components/Say";

/**
 * The fields of `<ContactForm>`. Posts to /api/contact; with JavaScript the answer shows in place,
 * without it the page reloads with ?contact=<state>. On success the form gives way to a "Message
 * sent" panel (the sent text quoted back with JavaScript, the reply address, "Write another"), which
 * takes the focus; an error shows in a red box by the button and keeps what was typed.
 */
type ContactFormClientProps = {
  site: string;
  page: string;
  offering?: string;
  lang: "en" | "ru";
  /** The signed-in visitor's verified email: shown, not editable (the server uses it). */
  email?: string;
  button?: string;
  buttonEn?: string;
};

export function ContactFormClient(props: ContactFormClientProps) {
  // On a page served from the CDN cache (app/s-anon) the query isn't known when it renders: the form
  // renders without a ?contact= answer, and the browser renders it again with the real query.
  return (
    <Suspense fallback={<ContactFormFields {...props} fromUrl={null} />}>
      <ContactFormFromUrl {...props} />
    </Suspense>
  );
}

function ContactFormFromUrl(props: ContactFormClientProps) {
  return <ContactFormFields {...props} fromUrl={useSearchParams()?.get("contact") ?? null} />;
}

function ContactFormFields({
  site,
  page,
  offering,
  lang,
  email,
  button,
  buttonEn,
  fromUrl,
}: ContactFormClientProps & { fromUrl: string | null }) {
  // Each of the form's words, in both languages on a Russian page (components/Say.tsx).
  const w = Object.fromEntries(
    Object.keys(CONTACT_WORDS.en).map((k) => {
      const key = k as keyof (typeof CONTACT_WORDS)["en"];
      return [key, <Say key={key} lang={lang} ru={CONTACT_WORDS[lang][key]} en={CONTACT_WORDS.en[key]} />];
    })
  ) as Record<keyof (typeof CONTACT_WORDS)["en"], ReactNode>;
  const [state, setState] = useState<ContactState | null>(isContactState(fromUrl) ? fromUrl : null);
  const [sent, setSent] = useState<{ message: string; email?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state === "ok") panel.current?.focus();
  }, [state]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const data = new FormData(formEl);
    setBusy(true);
    let next: ContactState = "error";
    try {
      const res = await fetch("/api/contact", { method: "POST", body: data, headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as { state?: unknown } | null;
      if (res.ok && isContactState(body?.state)) next = body.state;
    } catch {
      next = "error";
    }
    if (next === "ok") {
      const typed = String(data.get("email") ?? "").trim();
      setSent({ message: String(data.get("message") ?? "").trim(), ...(typed ? { email: typed } : {}) });
    }
    setState(next);
    setBusy(false);
  }

  function writeAnother(e: { preventDefault(): void }) {
    e.preventDefault();
    setSent(null);
    setState(null);
  }

  if (state === "ok") {
    const replyTo = email ?? sent?.email;
    return (
      <div
        ref={panel}
        role="status"
        tabIndex={-1}
        data-contact-state="ok"
        className="mt-3 rounded-xl border-2 border-emerald-300 bg-emerald-50 px-4 py-4 text-emerald-950 outline-none"
      >
        <p className="flex items-center gap-2 text-base font-semibold">
          <span aria-hidden="true" className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-sm text-white">
            ✓
          </span>
          {w.sentTitle}
        </p>
        <p className="mt-2 text-sm">{w.sentText}</p>
        {sent?.message ? (
          <figure className="mt-3">
            <figcaption className="text-xs font-medium text-emerald-900/80">{w.yourMessage}</figcaption>
            <blockquote className="mt-1 whitespace-pre-wrap break-words rounded-lg border-l-4 border-emerald-300 bg-white px-3 py-2 text-sm text-zinc-800" data-contact-sent-quote>
              {sent.message}
            </blockquote>
          </figure>
        ) : null}
        <p className="mt-3 text-sm">
          {replyTo ? (
            <>
              {w.sentReplyTo} <span className="font-medium">{replyTo}</span>.
            </>
          ) : (
            w.sentReplyByEmail
          )}
        </p>
        {/* A link, so it works without JavaScript too: the same page without ?contact=. */}
        <a
          href="?#contact"
          onClick={writeAnother}
          className="mt-3 inline-block rounded-lg border border-emerald-400 bg-white px-4 py-2 text-sm font-medium text-emerald-900 no-underline hover:bg-emerald-100"
          data-contact-write-another
        >
          {w.writeAnother}
        </a>
      </div>
    );
  }

  const input = "w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm";
  return (
    <form method="post" action="/api/contact" onSubmit={onSubmit} className="ap-contact mt-3 space-y-3">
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
      {state ? (
        <div role="alert" data-contact-state={state} className="rounded-lg border-2 border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
          <Say lang={lang} ru={CONTACT_STATE_TEXT[lang][state]} en={CONTACT_STATE_TEXT.en[state]} />
        </div>
      ) : null}
      <button type="submit" disabled={busy} className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60">
        {busy ? w.sending : button || buttonEn ? <Say lang={lang} ru={button ?? CONTACT_WORDS[lang].button} en={buttonEn ?? (lang === "en" ? (button ?? CONTACT_WORDS.en.button) : CONTACT_WORDS.en.button)} /> : w.button}
      </button>
    </form>
  );
}
