import { publicSitePath } from "@/lib/site-mount";
import { auth } from "@clerk/nextjs/server";
import { CurrentPathInput } from "@/components/CurrentPathInput";
import { NotifyMeStatus } from "@/components/NotifyMeStatus";
import { Say } from "@/components/Say";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { MAX_NAME } from "@/lib/contact-shared";
import { kitApiKey } from "@/lib/kit";
import { HONEYPOT_FIELD } from "@/lib/subscribe";

/**
 * "Get an email when the next class is announced." Posts to /api/subscribe, which adds the person
 * to the customer's Kit list. Renders nothing unless the customer has a Kit key, so pages look the
 * same until the owner sets it up. Signed-in people subscribe with one click (their account email).
 */
const WORDS = {
  en: {
    title: "Get notified about new classes",
    text: "Leave your email and we'll write when the next class is announced. No spam; unsubscribe in one click.",
    button: "Notify me",
    label: "Email address",
    name: "Your name (optional)",
    writeTo: "We'll write to",
  },
  ru: {
    title: "Узнать о старте курса",
    text: "Оставьте email, и мы напишем, когда объявим даты следующего потока. Без спама, отписаться можно в один клик.",
    button: "Сообщить мне",
    label: "Адрес email",
    name: "Ваше имя (необязательно)",
    writeTo: "Напишем на",
  },
} as const;

export async function NotifyMe({
  offering,
  site,
  page,
  topic = "all",
  lang = "en",
  title,
  text,
  button,
  titleEn,
  textEn,
  buttonEn,
  signedOut = false,
}: {
  /** Rendered for anyone signed out (a page cached for all of them, app/s-anon): don't ask who's signed in. */
  signedOut?: boolean;
  offering?: string;
  site?: string;
  /** The site page it is on ("index" for the home page): where a no-JavaScript submit returns when the page was rendered without its address (app/s-anon). */
  page?: string;
  topic?: string;
  /** Language of the form's own words (title, text, button, messages); `title`, `text` and `button` override them. */
  lang?: "en" | "ru";
  title?: string;
  text?: string;
  button?: string;
  /** On a Russian page with the "Show English" switch: the English title, text and button (else the defaults). */
  titleEn?: string;
  textEn?: string;
  buttonEn?: string;
}) {
  const w = WORDS[lang];
  const en = WORDS.en;
  const customer = offering ? customerOfOffering(offering) : site ? customerOfSite(site) : null;
  if (!customer || !kitApiKey(customer)) return null;
  const { userId } = signedOut ? { userId: null } : await auth();
  const email = userId ? await getCurrentUserEmail() : undefined;
  const fallback = offering ? `/p/${offering}` : publicSitePath(site!, page);

  return (
    <section aria-labelledby="notify-me" className="not-prose my-8 rounded-xl border border-zinc-200 bg-white p-5" data-notify-me>
      <h2 id="notify-me" className="text-base font-semibold text-zinc-900">
        <Say lang={lang} ru={title ?? w.title} en={titleEn ?? (lang === "en" ? (title ?? en.title) : en.title)} />
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        <Say lang={lang} ru={text ?? w.text} en={textEn ?? (lang === "en" ? (text ?? en.text) : en.text)} />
      </p>
      <form method="post" action="/api/subscribe" className="ap-notify mt-3 flex flex-wrap items-center gap-2">
        {offering ? <input type="hidden" name="offering" value={offering} /> : <input type="hidden" name="site" value={site} />}
        <input type="hidden" name="topic" value={topic} />
        <CurrentPathInput fallback={fallback} />
        {/* Invisible to people (and screen readers); bots fill it in. */}
        <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
          <label>
            Website <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        {email ? (
          <span className="text-sm text-zinc-700">
            <Say lang={lang} ru={w.writeTo} en={en.writeTo} /> <span className="font-medium">{email}</span>.
          </span>
        ) : (
          <>
            {/* A line of its own on a phone; before the email otherwise. A placeholder can't hold both
                languages for the "Show English" switch, so the label lies over the empty field and
                fades (still read out) once there is text. */}
            <label className="relative w-full min-w-0 text-sm sm:w-56">
              <input
                type="text"
                name="name"
                maxLength={MAX_NAME}
                autoComplete="name"
                placeholder=" "
                className="peer w-full rounded-lg border border-zinc-300 px-3 py-2"
              />
              <span className="pointer-events-none absolute inset-x-3 top-1/2 -translate-y-1/2 truncate text-zinc-500 opacity-0 peer-placeholder-shown:opacity-100">
                <Say lang={lang} ru={w.name} en={en.name} />
              </span>
            </label>
            <input
              type="email"
              name="email"
              required
              maxLength={254}
              autoComplete="email"
              placeholder="you@example.com"
              aria-label={w.label}
              className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            />
          </>
        )}
        <button type="submit" className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
          <Say lang={lang} ru={button ?? w.button} en={buttonEn ?? (lang === "en" ? (button ?? en.button) : en.button)} />
        </button>
      </form>
      <NotifyMeStatus lang={lang} />
    </section>
  );
}
