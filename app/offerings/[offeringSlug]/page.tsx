import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { calendarFeedSecret, feedUrls, signFeedToken } from "@/lib/calendar-feed";
import { requestOrigin } from "@/lib/request-origin";
import { telegramConfig } from "@/lib/telegram";
import { offeringProgress } from "@/lib/progress";
import { currentProgress } from "@/lib/progress-store";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PortalBreadcrumbs } from "@/components/portal/PortalBreadcrumbs";
import {
  type OfferingFormat,
  getOrderedLessons,
  loadOffering,
} from "@/lib/offerings";
import { ReleaseBadge } from "@/components/course/ReleaseBadge";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { isSafeSlug } from "@/lib/slug";
import { groupModules } from "@/lib/module-groups";
import { nextSession, sessionDate, sessionTimeRange, SESSION_ZONES } from "@/lib/live-sessions";
import { announcementsForViewer, loadOfferingAnnouncements } from "@/lib/announcements";
import { Announcements, type RenderedAnnouncement } from "@/components/course/Announcements";
import { compileAnnouncementMarkdown } from "@/lib/mdx-lesson-compile";
import { loadOfferingResources } from "@/lib/offering-resources";
import { hasRuNotes } from "@/lib/ru-notes";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { HouseholdSection } from "@/components/course/HouseholdSection";
import { loadEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { householdSeats, type Household } from "@/lib/household";
import { payerRecord } from "@/lib/household-payer";
import { getCurrentUserEmail, hasPaidAccessGrant, loadOfferingForViewer, mayViewOffering, requireOfferingAccess } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadStudentsForCustomer, todayUtc } from "@/lib/students";
import { formatRecordingsDate, isLimitedVideo, viewerRecordings } from "@/lib/recordings";

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams?: Promise<{ household?: string | string[] }>;
};

function formatBadgeLabel(format: OfferingFormat): string {
  if (format === "course" || format === "mini-course") return "Course";
  if (format === "webinar") return "Webinar";
  return "Workshop";
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) {
    return { title: "Not found" };
  }
  if (!(await mayViewOffering(offeringSlug))) return { title: "Course" };
  try {
    const offering = loadOffering(offeringSlug);
    return { title: `${offering.title} · Overview` };
  } catch {
    return { title: "Offering not found" };
  }
}

export default async function OfferingOverviewPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const householdResult = (await searchParams)?.household;

  if (!isSafeSlug(offeringSlug)) {
    notFound();
  }
  await requireOfferingAccess(offeringSlug);

  let offering;
  let canEdit = false;
  try {
    ({ offering, canEdit } = await loadOfferingForViewer(offeringSlug));
  } catch {
    notFound();
  }

  // Recordings named in offering.yaml only count once videos.yaml has them.
  let videos: OfferingVideoMap = {};
  try {
    videos = loadOfferingVideos(offeringSlug);
  } catch {
    videos = {};
  }

  // Limited recordings (#37): an expired one is named as such instead of "available".
  const customer = customerOfOffering(offeringSlug);
  const recordings = customer
    ? viewerRecordings(await getCurrentUserEmail(), offering, loadStudentsForCustomer(customer), offeringSlug, { canEdit, today: todayUtc(), justPaid: await hasPaidAccessGrant(offeringSlug) })
    : undefined;
  const recordingLabel = (assetId: string) => {
    const v = videos[assetId];
    if (!v) return null;
    if (recordings && !recordings.open && isLimitedVideo(v)) {
      return recordings.until ? `Recording was available until ${formatRecordingsDate(recordings.until)}` : "Recording no longer available";
    }
    return "Recording available";
  };

  // Announcements (#60): an invalid announcements.yaml never takes the course page down.
  let announcements: RenderedAnnouncement[] = [];
  let announcementsHaveRu = false;
  try {
    const visible = announcementsForViewer(loadOfferingAnnouncements(offeringSlug), { showUnreleased: canEdit });
    const resources = visible.some((a) => a.body) ? loadOfferingResources(offeringSlug) : {};
    announcementsHaveRu = visible.some((a) => a.body && hasRuNotes(a.body));
    announcements = await Promise.all(
      visible.map(async (a) => ({
        id: a.id,
        title: a.title,
        date: a.date,
        state: a.state,
        // Markdown only (no MDX components), so a body can't fail later while React renders the page.
        body: a.body ? await compileAnnouncementMarkdown({ offeringSlug, source: a.body, videos, resources }) : undefined,
      }))
    );
  } catch (e) {
    console.error(`[announcements] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
  }

  const lessons = getOrderedLessons(offering);
  const first = lessons[0];
  // Progress (#63): pages marked as done among those this viewer can open; "Continue" leads to the
  // first page not done yet.
  const progress = offeringProgress(await currentProgress(), offeringSlug, lessons.map((l) => l.lessonSlug));
  const resume = progress.doneCount ? lessons.find((l) => !progress.done.has(l.lessonSlug)) : undefined;
  // The next session that has not ended, from the whole schedule (drafts excluded): a lesson that
  // opens shortly before its session is still announced here. Only text is rendered; no Zoom details.
  const upcoming = nextSession(loadOffering(offeringSlug).modules.filter((m) => !m.draft));
  // A personal subscription link (lib/calendar-feed.ts) for the signed-in viewer, when sessions are ahead.
  const { userId } = await auth();
  const feedSecret = calendarFeedSecret();
  const feedToken = upcoming && userId && feedSecret ? signFeedToken(feedSecret, offeringSlug, userId) : null;
  const feed = feedToken ? feedUrls(await requestOrigin(), offeringSlug, feedToken) : null;
  const upcomingOpenPage = upcoming ? offering.modules.find((m) => m.slug === upcoming.module.slug)?.lessons[0]?.slug : undefined;
  const firstLessonHref = first
    ? `/offerings/${offeringSlug}/${first.lessonSlug}`
    : `/offerings/${offeringSlug}/lesson-1`;

  // Household members (#96): only the payer of this offering sees the section.
  let householdBox: { seats: number; household: Household | undefined } | null = null;
  try {
    const seats = householdSeats(loadOffering(offeringSlug));
    const customer = customerOfOffering(offeringSlug);
    const me = await getCurrentUserEmail();
    const paid = seats > 0 && customer && me ? payerRecord(loadEnrollmentRecords(customer), offeringSlug, me) : null;
    if (paid && customer) householdBox = { seats, household: loadHouseholds(customer).get(paid.stripeSession) };
  } catch (e) {
    console.error(`[household] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Telegram group (#97): shown when the offering has one and the bot is configured; the route
  // checks access again on click.
  const telegramGroup = Boolean(loadOffering(offeringSlug).telegram && telegramConfig());

  const dateLine = [offering.startDate, offering.endDate].filter(Boolean).join(" → ");

  return (
    <main className="mx-auto max-w-3xl px-6 py-8 lg:py-12">
      <PortalBreadcrumbs
        items={[
          { label: "Dashboard", href: "/dashboard" },
          { label: offering.title },
        ]}
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700">
          {formatBadgeLabel(offering.format)}
        </span>
      </div>

      <h1 className="mt-4 text-3xl font-bold tracking-tight text-zinc-900">{offering.title}</h1>

      {dateLine ? (
        <p className="mt-3 text-sm text-zinc-600">
          <span className="font-medium text-zinc-800">Dates </span>
          {dateLine}
        </p>
      ) : null}

      {offering.description ? (
        <p className="mt-4 text-base leading-relaxed text-zinc-700">{offering.description}</p>
      ) : null}

      {announcementsHaveRu ? <RuNotesToggle className="mt-6" /> : null}
      <Announcements items={announcements} />

      {upcoming ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm" data-next-session={upcoming.module.slug}>
          <p className="text-zinc-800">
            <span className="font-semibold">{upcoming.state === "live" ? "Live now" : "Next live session"}:</span>{" "}
            {upcoming.module.title} · {sessionDate(upcoming.live)} · {sessionTimeRange(upcoming.live, SESSION_ZONES[0]!.timeZone)} {SESSION_ZONES[0]!.label}
          </p>
          <span className="flex items-center gap-4">
            {upcomingOpenPage ? (
              <Link href={`/offerings/${offeringSlug}/${upcomingOpenPage}`} className="font-medium text-zinc-900 underline-offset-2 hover:underline">
                Details and Zoom
              </Link>
            ) : null}
            <a href={`/offerings/${offeringSlug}/calendar`} className="text-zinc-700 underline-offset-2 hover:underline">
              Add all sessions to calendar
            </a>
          </span>
          {feed ? (
            <p className="w-full text-xs text-zinc-600" data-calendar-feed>
              Or subscribe, so changes reach your calendar on their own:{" "}
              <a href={feed.google} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-zinc-900">
                Google Calendar
              </a>
              {" · "}
              <a href={feed.webcal} className="underline underline-offset-2 hover:text-zinc-900">
                Apple / Outlook
              </a>
              . The link is personal: don&apos;t share it.
            </p>
          ) : null}
        </div>
      ) : null}

      {!first ? (
        <p className="mt-8 text-sm text-zinc-600">Lessons will appear here when they open.</p>
      ) : (
      <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
        {resume ? (
          <Link
            href={`/offerings/${offeringSlug}/${resume.lessonSlug}`}
            className="inline-flex rounded-lg bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
          >
            Continue: {resume.title}
          </Link>
        ) : (
          <Link
            href={firstLessonHref}
            className="inline-flex rounded-lg bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
            aria-label="Continue to first lesson"
          >
            Open first lesson
          </Link>
        )}
        {progress.doneCount ? (
          <div className="min-w-48 text-sm text-zinc-700" data-progress={`${progress.doneCount}/${progress.total}`}>
            <p>
              {progress.doneCount} of {progress.total} pages done
            </p>
            <div className="mt-1 h-1.5 w-48 overflow-hidden rounded-full bg-zinc-200" aria-hidden="true">
              <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.round((100 * progress.doneCount) / Math.max(progress.total, 1))}%` }} />
            </div>
          </div>
        ) : null}
      </div>
      )}

      <section className="mt-12 border-t border-zinc-200 pt-10">
        <h2 className="text-xl font-semibold text-zinc-900">Lessons</h2>
        <ol className="mt-6 space-y-8">
          {groupModules(offering.modules).map((g) => (
            <li key={g.modules[0]!.slug}>
              {g.group ? <h3 className="mb-4 border-b border-zinc-200 pb-2 text-lg font-semibold text-zinc-900">{g.group}</h3> : null}
              <ol className="space-y-8">
                {g.modules.map((mod) => (
                  <li key={mod.slug}>
                    <p className="font-semibold text-zinc-900">{mod.title}</p>
                    {mod.live || mod.date || (mod.video && videos[mod.video]) ? (
                      <p className="mt-1 text-sm text-zinc-500">
                        {[
                          mod.live
                            ? `Live session ${sessionDate(mod.live)}, ${sessionTimeRange(mod.live, SESSION_ZONES[0]!.timeZone)} ${SESSION_ZONES[0]!.label}`
                            : mod.date
                              ? `Live session ${mod.date}`
                              : null,
                          mod.video ? recordingLabel(mod.video) : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    ) : null}
                    {mod.description ? <p className="mt-1 text-sm text-zinc-600">{mod.description}</p> : null}
                    <ul className="mt-3 space-y-2 border-l border-zinc-200 pl-4">
                      {mod.lessons.map((les) => (
                        <li key={les.slug}>
                          <Link
                            href={`/offerings/${offeringSlug}/${les.slug}`}
                            className="text-sm text-zinc-700 underline-offset-2 hover:text-zinc-900 hover:underline"
                          >
                            {les.title}
                          </Link>
                          <ReleaseBadge release={les.release} />
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-12 space-y-6 border-t border-zinc-200 pt-10">
        {householdBox ? (
          <HouseholdSection
            offering={offeringSlug}
            seats={householdBox.seats}
            household={householdBox.household}
            result={typeof householdResult === "string" ? householdResult : undefined}
          />
        ) : null}
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
            Resources
          </h3>
          <p className="mt-2 text-sm text-zinc-600">Resources will appear here.</p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
            Community
          </h3>
          {telegramGroup ? (
            <>
              <p className="mt-2 text-sm text-zinc-600">
                Questions and discussion happen in the course&apos;s private Telegram group. Only students can join: the button opens our bot, which
                checks your enrollment and sends you a personal invite link.
              </p>
              <a
                href={`/offerings/${offeringSlug}/telegram`}
                className="mt-3 inline-flex rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700"
                data-telegram-join
              >
                Join the Telegram group
              </a>
            </>
          ) : (
            <p className="mt-2 text-sm text-zinc-600">Telegram or community link coming soon.</p>
          )}
        </div>
      </section>
    </main>
  );
}
