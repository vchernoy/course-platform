import { auth } from "@clerk/nextjs/server";
import { syncReferralsFromCookie } from "@/lib/referral-visit";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PortalHeader } from "@/components/portal/PortalHeader";
import { canEditOfferingNow, getCurrentUserEmail, hasPaidAccessGrant } from "@/lib/authz";
import { offeringForViewer } from "@/lib/offering-release";
import { offeringProgress } from "@/lib/progress";
import { currentProgress } from "@/lib/progress-store";
import {
  type OfferingFormat,
  type OfferingMeta,
  describeOfferingSize,
  listOfferingSlugs,
  loadOffering,
  offeringReleased,
} from "@/lib/offerings";
import { emailAccessUntil, emailHasOfferingAccess, todayUtc } from "@/lib/students";
import { emailRecordingsUntil, formatRecordingsDate } from "@/lib/recordings";
import { listedOfferings, listedSites, type ListedOffering, type ListedSite } from "@/lib/listings";
import { nextSession, sessionDate, sessionTimeRange, SESSION_ZONES } from "@/lib/live-sessions";
import { announcementsForViewer, loadOfferingAnnouncements } from "@/lib/announcements";
import { AVAILABLE_SECTION_ID, EmptyDashboard, publiclyListedCount } from "@/components/dashboard/EmptyDashboard";

type GroupKey = "courses" | "webinars" | "workshops";

const GROUP_LABELS: Record<GroupKey, string> = {
  courses: "Courses",
  webinars: "Webinars",
  workshops: "Workshops",
};

const GROUP_ORDER: GroupKey[] = ["courses", "webinars", "workshops"];

function formatToGroup(format: OfferingFormat): GroupKey {
  if (format === "course" || format === "mini-course") return "courses";
  if (format === "webinar") return "webinars";
  return "workshops";
}

function formatBadgeLabel(format: OfferingFormat): string {
  if (format === "course" || format === "mini-course") return "Course";
  if (format === "webinar") return "Webinar";
  return "Workshop";
}

function OfferingCard({ slug, offering, accessUntil, recordingsUntil, unlisted, nextLive, news, done }: { slug: string; offering: OfferingMeta; accessUntil: string | null; recordingsUntil?: string | null; unlisted: boolean; nextLive?: string; news: string[]; done?: { doneCount: number; total: number } }) {
  const href = `/offerings/${slug}`;

  const dateLine = [offering.startDate, offering.endDate].filter(Boolean).join(" → ");

  return (
    <article className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
      <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700">
              {formatBadgeLabel(offering.format)}
            </span>
            <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
              Available
            </span>
            {unlisted ? <UnlistedBadge /> : null}
          </div>
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-zinc-900">{offering.title}</h3>
            {offering.description ? (
              <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-zinc-600">
                {offering.description}
              </p>
            ) : null}
            {dateLine ? (
              <p className="mt-2 text-sm text-zinc-600">
                <span className="font-medium text-zinc-700">Dates </span>
                {dateLine}
              </p>
            ) : null}
            <p className="mt-2 text-sm text-zinc-600">
              <span className="font-medium text-zinc-700">Lessons </span>
              {describeOfferingSize(offering)}
            </p>
            {done?.doneCount ? (
              <p className="mt-2 text-sm text-emerald-800" data-progress={`${done.doneCount}/${done.total}`}>
                <span className="font-medium">Progress </span>
                {done.doneCount} of {done.total} pages done
              </p>
            ) : null}
            {news.length ? (
              <ul className="mt-2 space-y-0.5 text-sm text-amber-900" data-announcements>
                {news.map((t) => (
                  <li key={t}>📣 {t}</li>
                ))}
              </ul>
            ) : null}
            {nextLive ? (
              <p className="mt-2 text-sm text-sky-900" data-next-session>
                <span className="font-medium">Next live session </span>
                {nextLive}
              </p>
            ) : null}
            {accessUntil ? (
              <p className="mt-2 text-sm text-zinc-600">
                <span className="font-medium text-zinc-700">Access until </span>
                {accessUntil}
              </p>
            ) : null}
            {recordingsUntil ? (
              <p className="mt-2 text-sm text-zinc-600" data-recordings-until>
                <span className="font-medium text-zinc-700">{recordingsUntil < todayUtc() ? "Recordings were available until " : "Recordings until "}</span>
                {formatRecordingsDate(recordingsUntil)}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:self-start">
          <Link href={href} className="inline-flex justify-center rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800">
            Open
          </Link>
          <Link
            href={`${href}/help`}
            className="inline-flex justify-center rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 hover:bg-zinc-50"
            data-help-link
          >
            Help<span className="sr-only"> with {offering.title}</span>
          </Link>
        </div>
      </div>
    </article>
  );
}

function UnlistedBadge({ label = "Unlisted" }: { label?: string }) {
  return (
    <span
      className="inline-flex rounded-full border border-dashed border-zinc-400 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-zinc-600"
      title={label === "Unlisted" ? "Not listed for students and visitors; reachable by link. You see it because you edit it." : "Not listed for students and visitors. You see it because you edit it."}
      data-unlisted
    >
      {label}
    </span>
  );
}

/** Courses and pages the viewer can buy or read: public ones, plus unlisted ones they edit (marked). */
function AvailableSection({ offerings, sites }: { offerings: ListedOffering[]; sites: ListedSite[] }) {
  if (offerings.length === 0 && sites.length === 0) return null;
  return (
    <section aria-labelledby={AVAILABLE_SECTION_ID} className="mt-12">
      <h2 id={AVAILABLE_SECTION_ID} className="text-lg font-semibold tracking-tight text-zinc-900">
        More classes and pages
      </h2>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {offerings.map(({ slug, offering, unlisted, label }) => (
          <li key={slug} className="flex flex-col rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700">
                {formatBadgeLabel(offering.format)}
              </span>
              {label ? <UnlistedBadge label={label} /> : unlisted ? <UnlistedBadge /> : null}
            </div>
            <h3 className="mt-3 text-base font-semibold text-zinc-900">{offering.title}</h3>
            {offering.description ? <p className="mt-1 line-clamp-3 text-sm text-zinc-600">{offering.description}</p> : null}
            <div className="mt-auto flex items-center justify-between gap-3 pt-4">
              <span className="text-sm font-medium text-zinc-800">
                {offering.enrollment?.status === "open" ? offering.enrollment.price ?? "" : offering.enrollment?.status === "waitlist" ? "Waitlist" : ""}
              </span>
              <Link
                href={`/p/${slug}`}
                className="inline-flex rounded-lg bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800"
              >
                See the course
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {sites.length ? (
        <ul className="mt-6 space-y-2">
          {sites.map((site) => (
            <li key={site.slug} className="flex items-center gap-2 text-sm">
              <Link href={site.href} className="text-zinc-800 underline-offset-2 hover:underline">
                {site.title}
              </Link>
              {site.label ? <UnlistedBadge label={site.label} /> : site.unlisted ? <UnlistedBadge /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Null for a course whose file is refused: it is left out, and the rest of the page stays. The admin says why. */
function loadOfferingOrNull(slug: string): OfferingMeta | null {
  try {
    return loadOffering(slug);
  } catch {
    return null;
  }
}

export default async function DashboardPage() {
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }

  // Clicks on referral links made before signing in move into the profile (#24).
  await syncReferralsFromCookie();
  const email = await getCurrentUserEmail();
  const allSlugs = listOfferingSlugs();
  const accessible: { slug: string; meta: OfferingMeta }[] = [];
  for (const slug of allSlugs) {
    if (!(email && emailHasOfferingAccess(email, slug)) && !(await hasPaidAccessGrant(slug))) continue;
    const meta = loadOfferingOrNull(slug);
    // A draft or not-yet-open offering (#73) is listed only for its owners and editors.
    if (!meta || (!offeringReleased(meta) && !(await canEditOfferingNow(email, slug)))) continue;
    accessible.push({ slug, meta });
  }

  const available = await listedOfferings(email, new Set(accessible.map((a) => a.slug)));
  const sites = await listedSites(email);

  const progress = await currentProgress();
  const grouped: Record<GroupKey, { slug: string; offering: OfferingMeta; unlisted: boolean; nextLive?: string; news: string[]; done: { doneCount: number; total: number } }[]> = {
    courses: [],
    webinars: [],
    workshops: [],
  };

  for (const { slug, meta } of accessible) {
    // Count only the pages this viewer can open (drafts and scheduled pages stay hidden, #48).
    const offering = offeringForViewer(meta, { showUnreleased: await canEditOfferingNow(email, slug) });
    // Editors see their unlisted courses marked here too (not while previewing).
    const unlisted = offering.visibility === "unlisted" && (await canEditOfferingNow(email, slug));
    const upcoming = nextSession(meta.modules.filter((m) => !m.draft));
    const nextLive = upcoming
      ? `${upcoming.state === "live" ? "now · " : ""}${upcoming.module.title} · ${sessionDate(upcoming.live)}, ${sessionTimeRange(upcoming.live, SESSION_ZONES[0]!.timeZone)} ${SESSION_ZONES[0]!.label}`
      : undefined;
    // The two newest announcements students can see (#60); a broken announcements.yaml shows none.
    let news: string[] = [];
    try {
      news = announcementsForViewer(loadOfferingAnnouncements(slug), { showUnreleased: false }).slice(0, 2).map((a) => a.title);
    } catch {
      news = [];
    }
    const done = offeringProgress(progress, slug, offering.modules.flatMap((m) => m.lessons.map((l) => l.slug)));
    grouped[formatToGroup(offering.format)].push({ slug, offering, unlisted, nextLive, news, done });
  }

  return (
    <>
      <PortalHeader email={email} activeNav="dashboard" />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="border-b border-zinc-200 pb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl">
            Dashboard
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-zinc-600 sm:text-base">
            Your enrolled offerings and materials. Open a card to continue where you left off.
          </p>
        </div>

        {accessible.length === 0 ? (
          <EmptyDashboard email={email} hasAvailable={available.length > 0} browse={publiclyListedCount(available, sites) > 0} />
        ) : (
          <div className="mt-10 space-y-12">
            {GROUP_ORDER.map((key) => {
              const items = grouped[key];
              if (items.length === 0) return null;
              return (
                <section key={key} aria-labelledby={`group-${key}`}>
                  <h2
                    id={`group-${key}`}
                    className="text-lg font-semibold tracking-tight text-zinc-900"
                  >
                    {GROUP_LABELS[key]}
                  </h2>
                  <ul className="mt-4 space-y-4">
                    {items.map(({ slug, offering, unlisted, nextLive, news, done }) => (
                      <li key={slug}>
                        <OfferingCard slug={slug} offering={offering} accessUntil={email ? emailAccessUntil(email, slug) : null} recordingsUntil={email ? emailRecordingsUntil(email, slug, offering) : null} unlisted={unlisted} nextLive={nextLive} news={news} done={done} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
        <AvailableSection offerings={available} sites={sites} />
        <p className="mt-10 text-sm text-zinc-600">
          Know someone who&apos;d like a course?{" "}
          <Link href="/dashboard/referrals" className="font-medium text-zinc-900 underline underline-offset-2" data-share-course>
            Share a course
          </Link>
        </p>
        <p className="mt-2 text-sm text-zinc-600">
          Wrote to a course team through a site&apos;s form?{" "}
          <Link href="/dashboard/messages" className="font-medium text-zinc-900 underline underline-offset-2" data-my-messages-link>
            Your messages
          </Link>
        </p>
      </main>
    </>
  );
}
