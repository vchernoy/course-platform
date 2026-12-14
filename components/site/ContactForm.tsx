import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { ContactFormClient } from "@/components/site/ContactFormClient";
import { CONTACT_WORDS } from "@/components/site/contact-words";
import { getCurrentUserEmail } from "@/lib/authz";
import { contactPagePath } from "@/lib/contact";
import { throttleStore } from "@/lib/contact-throttle";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { isSafeSlug } from "@/lib/slug";
import { MessengerLink } from "@/components/MessengerLink";
import { Say } from "@/components/Say";
import { loadOffering } from "@/lib/offerings";
import { loadSite } from "@/lib/sites";

/**
 * "Write to us" on a site page (`<ContactForm />`, lib/contact-submit.ts): a visitor who is not
 * enrolled asks the course team a question by email. Rendered with id="contact", so
 * `[Write to us](#contact)` links to it. Like NotifyMe, a signed-in visitor sees their verified
 * email instead of a field. Renders nothing until the customer's users source can record messages.
 * Without Redis (the anonymous limits) a signed-out visitor is asked to sign in.
 */
export async function ContactForm({
  siteSlug,
  pageSlug,
  offering,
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
  siteSlug: string;
  pageSlug: string;
  /** The course the questions are about: its team gets them (the site's owners without one). */
  offering?: string;
  lang?: "en" | "ru";
  title?: string;
  text?: string;
  button?: string;
  /** On a Russian page with the "Show English" switch: the English title, text and button (else the defaults). */
  titleEn?: string;
  textEn?: string;
  buttonEn?: string;
}) {
  const w = CONTACT_WORDS[lang];
  const en = CONTACT_WORDS.en;
  const customer = customerOfSite(siteSlug);
  if (offering !== undefined && (!isSafeSlug(offering) || !customer || customerOfOffering(offering) !== customer)) {
    return (
      <aside role="alert" data-content-error="ContactForm" className="my-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        ContactForm: offering &quot;{offering}&quot; is not a course of this site&apos;s customer.
      </aside>
    );
  }
  if (!customer || !enrollmentsWritable(customer)) return null;
  const { userId } = signedOut ? { userId: null } : await auth();
  const email = userId ? await getCurrentUserEmail() : undefined;
  const here = contactPagePath(siteSlug, pageSlug) ?? `/s/${siteSlug}`;
  // The course's Messenger link, else the site's: another way to reach the team besides email.
  let messenger: string | undefined;
  try {
    messenger = (offering ? loadOffering(offering).messenger : undefined) ?? loadSite(siteSlug).messenger;
  } catch {
    messenger = undefined;
  }

  return (
    <section id="contact" aria-labelledby="contact-title" className="not-prose my-8 scroll-mt-20 rounded-xl border border-zinc-200 bg-white p-5" data-contact-form>
      <h2 id="contact-title" className="text-base font-semibold text-zinc-900">
        <Say lang={lang} ru={title ?? w.title} en={titleEn ?? (lang === "en" ? (title ?? en.title) : en.title)} />
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        <Say lang={lang} ru={text ?? w.text} en={textEn ?? (lang === "en" ? (text ?? en.text) : en.text)} />
      </p>
      {!email && !throttleStore() ? (
        // Anonymous messages need the Redis limits; signed-in ones are limited by the stored files.
        <p className="mt-3 text-sm text-zinc-700" data-contact-sign-in>
          <Link href={`/sign-in?redirect_url=${encodeURIComponent(`${here}#contact`)}`} className="font-medium text-zinc-900 underline underline-offset-2">
            <Say lang={lang} ru={w.signInLink} en={en.signInLink} />
          </Link>
          <Say lang={lang} ru={w.signInRest} en={` ${en.signInRest}`} />
        </p>
      ) : (
        <ContactFormClient site={siteSlug} page={pageSlug} offering={offering} lang={lang} email={email} button={button} buttonEn={buttonEn} />
      )}
      <MessengerLink href={messenger} lang={lang} />
    </section>
  );
}
