import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ContactThreadOwner } from "@/components/messages/ContactThreadOwner";
import { MESSAGE_WORDS } from "@/components/messages/words";
import { PortalBreadcrumbs } from "@/components/portal/PortalBreadcrumbs";
import { getCurrentUserEmails } from "@/lib/authz";
import { liveStore } from "@/lib/live-store";
import { myContactThreads } from "@/lib/my-messages";
import { sitePageHref } from "@/lib/no-access";
import { isStudentReplyState } from "@/components/help/QuestionThread";
import { ownerContactReplyAction } from "@/lib/reply-actions";
import { loadSite, sitePageLanguage } from "@/lib/sites";

type Props = { searchParams: Promise<{ replied?: string | string[]; m?: string | string[] }> };

export const metadata: Metadata = { title: "Messages", robots: { index: false, follow: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/**
 * "Your messages" (#266): the signed-in person's conversations from site contact forms, on any
 * customer's site, with a reply box. Which ones: lib/my-messages.ts.
 */
export default async function MessagesPage({ searchParams }: Props) {
  const emails = await getCurrentUserEmails();
  if (!emails.length) redirect("/sign-in?redirect_url=/dashboard/messages");
  const threads = await myContactThreads(emails);
  const sp = await searchParams;
  const replied = one(sp.replied);
  const target = one(sp.m);
  const rows = threads.map((t) => {
    let siteTitle = t.message.site;
    let lang: "en" | "ru" = "en";
    try {
      const meta = loadSite(t.message.site);
      siteTitle = meta.title;
      lang = sitePageLanguage(meta, t.message.page);
    } catch {
      /* a site removed since: keep its slug */
    }
    return { t, siteTitle, lang };
  });
  // The page speaks Russian when every conversation on it came from a Russian page.
  const lang: "en" | "ru" = rows.length && rows.every((r) => r.lang === "ru") ? "ru" : "en";
  const w = MESSAGE_WORDS[lang];
  const live = liveStore();

  return (
    <main lang={lang} className="mx-auto max-w-3xl px-6 py-8 lg:py-12">
      <PortalBreadcrumbs items={[{ label: w.back, href: "/dashboard" }, { label: w.title }]} />
      <h1 className="mt-4 text-3xl font-bold tracking-tight text-zinc-900">{w.title}</h1>
      <p className="mt-2 text-sm text-zinc-600">{w.intro}</p>
      {live ? null : <p className="mt-1 text-xs text-zinc-500">{w.later}</p>}
      {rows.length ? (
        <ul className="mt-8 space-y-4" data-my-messages>
          {rows.map(({ t, siteTitle, lang: l }) => (
            <ContactThreadOwner
              key={`${t.message.site}/${t.message.id}`}
              thread={t}
              lang={l}
              siteTitle={siteTitle}
              pageHref={sitePageHref({ site: t.message.site, page: t.message.page })}
              action={ownerContactReplyAction}
              result={target === `${t.message.site}.${t.message.id}` && isStudentReplyState(replied) ? replied : undefined}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-8 rounded-xl border border-zinc-200 bg-white p-5 text-sm text-zinc-600" data-no-messages>
          {w.none}
        </p>
      )}
    </main>
  );
}
