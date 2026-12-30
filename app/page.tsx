import { StylePicker } from "@/components/theme/StylePicker";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { PLATFORM_NAME, PLATFORM_TAGLINE } from "@/lib/brand";
import { redirect } from "next/navigation";
import { isPublicOfferingLanding, listOfferingSlugs, loadOffering, effectiveOfferingVisibility } from "@/lib/offerings";
import { listSiteSlugs, loadSite } from "@/lib/sites";
import { siteEntryHref, siteListedPublicly } from "@/lib/site-access";

function signUpLinkEnabled(): boolean {
  const v = process.env.NEXT_PUBLIC_SHOW_SIGN_UP_LINK;
  if (v == null || v === "") return true;
  return v.toLowerCase() !== "false";
}

/** Public (not unlisted) course pages and sites, for the signed-out home page. */
function publicListings() {
  const offerings: { slug: string; title: string; description?: string }[] = [];
  const sites: { slug: string; title: string; href: string }[] = [];
  try {
    for (const slug of listOfferingSlugs()) {
      try {
        const o = loadOffering(slug);
        if (isPublicOfferingLanding(o) && effectiveOfferingVisibility(o) === "public") {
          offerings.push({ slug, title: o.title, description: o.description });
        }
      } catch {
        /* skip invalid offerings */
      }
    }
    for (const slug of listSiteSlugs()) {
      try {
        const s = loadSite(slug);
        const now = Date.now();
        if (siteListedPublicly(s, now)) sites.push({ slug, title: s.title, href: siteEntryHref(slug, s, now) });
      } catch {
        /* skip invalid sites */
      }
    }
  } catch {
    /* listing must never break the home page */
  }
  return { offerings, sites };
}

export default async function HomePage() {
  const { userId } = await auth();
  // Signed-in users land on their dashboard (their courses, webinars and access dates).
  if (userId) redirect("/dashboard");

  const { offerings, sites } = publicListings();

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-6 py-16">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-900">{PLATFORM_NAME}</h1>
          <StylePicker />
        </div>
        <p className="text-lg text-zinc-700">{PLATFORM_TAGLINE}.</p>
        <p className="text-zinc-600">
          {PLATFORM_NAME} hosts online courses with live classes on Zoom, recordings, interactive lessons with calculators and
          charts, and public pages and articles by course authors. Students sign in to open the courses they enrolled in; anyone
          can read the public pages.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <Link href="/sign-in" className="inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
            Sign in
          </Link>
          {signUpLinkEnabled() ? (
            <Link href="/sign-up" className="text-sm text-zinc-600 underline-offset-2 hover:text-zinc-900 hover:underline">
              Create an account
            </Link>
          ) : null}
        </div>
      </header>

      {offerings.length ? (
        <section aria-labelledby="home-offerings" className="space-y-3">
          <h2 id="home-offerings" className="text-lg font-semibold text-zinc-900">Upcoming classes and webinars</h2>
          <ul className="space-y-3">
            {offerings.map((o) => (
              <li key={o.slug} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
                <Link href={`/p/${o.slug}`} className="font-medium text-zinc-900 underline-offset-2 hover:underline">
                  {o.title}
                </Link>
                {o.description ? <p className="mt-1 text-sm text-zinc-600">{o.description}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sites.length ? (
        <section aria-labelledby="home-sites" className="space-y-3">
          <h2 id="home-sites" className="text-lg font-semibold text-zinc-900">Sites</h2>
          <ul className="list-disc space-y-1 pl-5">
            {sites.map((s) => (
              <li key={s.slug}>
                <Link href={s.href} className="text-zinc-800 underline-offset-2 hover:underline">
                  {s.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="home-about" className="space-y-2 text-sm text-zinc-600">
        <h2 id="home-about" className="text-base font-semibold text-zinc-900">Signing in</h2>
        <p>
          You can sign in with your email or with your Google account. We use only your name and email address from Google, to
          sign you in and give you access to your courses; we don&apos;t post anything or read other data. Details are in the{" "}
          <Link href="/privacy" className="underline underline-offset-2">privacy policy</Link>.
        </p>
      </section>

      <footer className="flex gap-4 border-t border-zinc-200 pt-6 text-sm text-zinc-500">
        <Link href="/privacy" className="hover:text-zinc-800">Privacy</Link>
        <Link href="/terms" className="hover:text-zinc-800">Terms</Link>
      </footer>
    </main>
  );
}
