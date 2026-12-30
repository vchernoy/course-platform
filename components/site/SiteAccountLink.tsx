"use client";

import { StylePicker } from "@/components/theme/StylePicker";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const WORDS = {
  en: { signIn: "Sign in", mine: "My courses" },
  ru: { signIn: "Войти", mine: "Мои курсы" },
} as const;

/** The page slug of a site path (/s/<site> → "index", /s/<site>/<page> → page). */
export function sitePageOfPath(siteSlug: string, pathname: string): string {
  const rest = pathname.slice(`/s/${siteSlug}`.length).replace(/^\/+|\/+$/g, "");
  return rest.split("/")[0] || "index";
}

/** Where "Sign in" goes: Clerk's page (it also offers "Sign up"), back to this same-site page after. */
export function siteSignInHref(pathname: string, search: string): string {
  const here = pathname + (search ? `?${search}` : "");
  if (!here.startsWith("/") || here.startsWith("//")) return "/sign-in";
  return `/sign-in?redirect_url=${encodeURIComponent(here)}`;
}

/**
 * The site header's account link: "Sign in" for a signed-out visitor (sign-up is one click from
 * there), "My courses" (the dashboard) once signed in. In the page's own language.
 */
export function SiteAccountLink({
  siteSlug,
  signedIn,
  languages,
  fallback,
}: {
  siteSlug: string;
  signedIn: boolean;
  /** Page slug → its language (lib/sites.ts sitePageLanguage). */
  languages: Record<string, "en" | "ru">;
  fallback: "en" | "ru";
}) {
  const pathname = usePathname() ?? `/s/${siteSlug}`;
  const search = useSearchParams()?.toString() ?? "";
  const lang = languages[sitePageOfPath(siteSlug, pathname)] ?? fallback;
  const w = WORDS[lang];
  const cls = "rounded-lg border border-zinc-300 px-3 py-1 text-sm font-medium text-zinc-900 hover:bg-zinc-50";
  const account = signedIn ? (
    <Link prefetch={false} href="/dashboard" className={cls} data-site-account="dashboard">
      {w.mine}
    </Link>
  ) : (
    <Link prefetch={false} href={siteSignInHref(pathname, search)} className={cls} data-site-account="sign-in">
      {w.signIn}
    </Link>
  );
  return (
    <div lang={lang} className="flex max-w-full flex-wrap items-center gap-2">
      <StylePicker language={lang} />
      {account}
    </div>
  );
}
