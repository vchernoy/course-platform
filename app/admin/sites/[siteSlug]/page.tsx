import { mountedPageSlug, publicSitePath, publishedMount, siteHomePage } from "@/lib/site-mount";
import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { SitePageCreateForm } from "@/components/admin/SitePageCreateForm";
import { ConfirmActionButton } from "@/components/admin/ConfirmActionButton";
import { canAdminAccessSite, canAdminMutateSite, canAdminPublishSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { getSitePageDisplayTitle } from "@/lib/admin-site-pages";
import { deleteSitePageAction, hideSitePageAction } from "@/lib/admin-site-page-actions";
import { contentChangesBlockedReason } from "@/lib/drafts/content-changes";
import {
  effectiveSiteVisibility,
  isPublicSite,
  listSitePageSlugs,
  loadSite,
} from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { siteNowMs, sitePageOwnLabel, sitePageView, siteRelease, siteStateLabel } from "@/lib/site-access";

type Props = {
  params: Promise<{ siteSlug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug } = await params;
  if (!isSafeSlug(siteSlug)) {
    return { title: "Admin · Site" };
  }
  try {
    const s = loadSite(siteSlug);
    return { title: `${s.title} · Admin` };
  } catch {
    return { title: "Admin · Site" };
  }
}

export default async function AdminSiteDetailPage({ params }: Props) {
  const { siteSlug } = await params;

  if (!isSafeSlug(siteSlug)) {
    notFound();
  }

  const email = await getCurrentUserEmail();
  if (!canAdminAccessSite(email, siteSlug)) {
    forbidden();
  }

  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    notFound();
  }

  const visibility = effectiveSiteVisibility(site);
  const pages = listSitePageSlugs(siteSlug);
  const publicOk = isPublicSite(site);
  // The team opens every page at its real URL, drafts and private pages included (#73).
  const now = siteNowMs();
  const team = { email, isTeam: true };
  const siteLabel = siteStateLabel({ visibility, release: siteRelease(site, now) });

  const canMutatePages = Boolean(email && canAdminMutateSite(email, siteSlug));
  // Create/delete change published files directly: owners only, like publishing a draft (#118).
  const canPublishPages = Boolean(email && canAdminPublishSite(email, siteSlug));
  const structureDisabledReason: string | null = canPublishPages
    ? contentChangesBlockedReason("sites", siteSlug)
    : "Only site owners can create, open, hide or delete pages.";
  const structureDisabled = structureDisabledReason !== null;

  return (
    <main>
      <nav className="text-sm text-zinc-600">
        <Link href="/admin/sites" className="hover:text-zinc-900">
          Sites
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <span className="text-zinc-900">{site.title}</span>
      </nav>

      <h1 className="mt-4 text-2xl font-bold tracking-tight text-zinc-900">{site.title}</h1>
      <p className="mt-1 text-xs text-zinc-500">{siteSlug}</p>
      {canMutatePages ? (
        <p className="mt-3">
          <Link
            href={`/admin/sites/${siteSlug}/messages`}
            className="inline-flex rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
          >
            Messages
          </Link>
        </p>
      ) : null}

      <dl className="mt-6 grid gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
          <dt className="text-zinc-500">Visibility</dt>
          <dd className="font-medium text-zinc-800">
            {visibility}
            {site.draft ? " · draft" : site.opensAt ? ` · opens ${site.opensAt.replace("T", " ")}` : ""}
          </dd>
        </div>
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
          <dt className="text-zinc-500">Public URL</dt>
          <dd className="font-medium text-zinc-800">
            {publicOk ? (
              <span className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <code className="text-xs text-zinc-700">{publicSitePath(siteSlug, siteHomePage(site))}</code>
                <Link href={publicSitePath(siteSlug, siteHomePage(site))} className="text-sm text-emerald-700 underline-offset-2 hover:underline">
                  Open public page
                </Link>
              </span>
            ) : (
              <span className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="text-zinc-500">{siteLabel ?? "Private"}: not open to visitors</span>
                <Link href={publicSitePath(siteSlug, siteHomePage(site))} className="text-sm text-emerald-700 underline-offset-2 hover:underline">
                  Open as team
                </Link>
              </span>
            )}
          </dd>
        </div>
      </dl>

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Navigation (site.yaml)</h2>
        {site.navigation.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">No nav entries.</p>
        ) : (
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-zinc-800">
            {site.navigation.map((item) => (
              <li key={`${item.page}:${item.title}`}>
                <span className="font-medium">{item.title}</span>{" "}
                <span className="text-zinc-500">
                  (
                  {item.page === siteHomePage(site) ? (
                    <Link href={publicSitePath(siteSlug, siteHomePage(site))} className="text-emerald-700 hover:underline">
                      /
                    </Link>
                  ) : (
                    <Link
                      href={publicSitePath(siteSlug, item.page)}
                      className="text-emerald-700 hover:underline"
                    >
                      /{mountedPageSlug(item.page, publishedMount(siteSlug, site))}
                    </Link>
                  )}
                  )
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Create page</h2>
        <p className="mt-1 text-xs text-zinc-500">
          Adds <code className="text-[11px]">pages/&lt;slug&gt;.mdx</code> under <code className="text-[11px]">content/sites/{siteSlug}/</code> and its
          settings in <code className="text-[11px]">site.yaml</code>.
        </p>
        <div className="mt-3 max-w-md">
          <SitePageCreateForm
            siteSlug={siteSlug}
            disabled={structureDisabled}
            disabledReason={structureDisabledReason}
          />
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Site pages</h2>
        <ul className="mt-3 space-y-3 text-sm text-zinc-800">
          {pages.map((p) => {
            const displayTitle = getSitePageDisplayTitle(site, p);
            const href = publicSitePath(siteSlug, p);
            const view = sitePageView(site, p, team, now);
            const stateLabel = view ? sitePageOwnLabel(site, view, now) : null;
            const hidden = site.pages?.[p]?.draft === true;
            return (
              <li
                key={p}
                className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-zinc-100 bg-white px-3 py-2"
              >
                <span>
                  <span className="font-medium text-zinc-900">{displayTitle}</span>
                  <span className="text-zinc-400"> · {p}</span>
                  {stateLabel ? (
                    <span className="ml-2 text-[0.65rem] font-semibold uppercase tracking-wider text-amber-700" data-site-state-badge>
                      {stateLabel}
                    </span>
                  ) : null}
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {canMutatePages ? (
                    <Link
                      href={`/admin/sites/${siteSlug}/pages/${p}/edit`}
                      className="text-xs font-medium text-zinc-600 underline-offset-2 hover:text-zinc-900 hover:underline"
                    >
                      Edit draft
                    </Link>
                  ) : null}
                  {p !== "index" && canPublishPages ? (
                    <>
                      {/* A key per state: after the change, the button for the next one starts afresh. */}
                      {hidden ? (
                        <ConfirmActionButton
                          key="open"
                          action={hideSitePageAction.bind(null, siteSlug, p, false)}
                          label="Open to visitors"
                          busyLabel="Opening…"
                          accessibleName={`Open page ${p} to visitors`}
                          question={`Open page "${displayTitle}" (${p})? It will no longer be hidden: everyone who may read this site can open it, and it shows in the menu if it is listed there.`}
                          disabled={structureDisabled}
                        />
                      ) : (
                        <ConfirmActionButton
                          key="hide"
                          action={hideSitePageAction.bind(null, siteSlug, p, true)}
                          label="Hide"
                          busyLabel="Hiding…"
                          accessibleName={`Hide page ${p}`}
                          question={`Hide page "${displayTitle}" (${p})? Visitors will get "not found" at its address, and it leaves the menu. Its text stays, and you can open it again.`}
                          disabled={structureDisabled}
                        />
                      )}
                      <ConfirmActionButton
                        action={deleteSitePageAction.bind(null, siteSlug, p)}
                        label="Delete page"
                        busyLabel="Deleting…"
                        accessibleName={`Delete page ${p}`}
                        question={`Delete page "${displayTitle}" (${p})? Its text, its menu entry and settings, and everyone's saved drafts of it are removed. Links to it will stop working. To take it off the site and keep the text, hide it instead.`}
                        danger
                        disabled={structureDisabled}
                      />
                    </>
                  ) : null}
                  <Link href={href} className="text-xs font-medium text-emerald-700 underline-offset-2 hover:underline">
                    {stateLabel ? "Open page" : "Open public page"}
                  </Link>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <p className="mt-10 rounded-lg border border-dashed border-zinc-200 bg-zinc-50/80 p-4 text-sm text-zinc-600">
        <span className="font-medium text-zinc-800">Edit draft</span> changes a page&apos;s text: a draft is saved first and an owner
        publishes it. Creating, opening, hiding and deleting a page change the published files right away, without a draft. A page
        that a redirect, a section address or a course needs can&apos;t be hidden or deleted; the message says what to change first.
        See <span className="font-medium text-zinc-800">docs/admin-authoring.md</span>.
      </p>
    </main>
  );
}
