import Link from "next/link";
import type { Metadata } from "next";
import type { ImgHTMLAttributes } from "react";
import { notFound } from "next/navigation";
import { LessonPager } from "@/components/course/LessonPager";
import { MarkDoneButton } from "@/components/course/MarkDoneButton";
import { LegacyInputsProvider } from "@/components/mdx/LegacyInputsProvider";
import { SelfTestResultsProvider } from "@/components/mdx/SelfTestResultsContext";
import { currentSelfTestResults } from "@/lib/self-test-store";
import { resultsFor } from "@/lib/self-test-results";
import { saveSelfTestResultAction } from "@/lib/self-test-actions";
import { rememberLastPage } from "@/lib/last-page-visit";
import { logPageOpened } from "@/lib/course-log-visit";
import { pagesOf } from "@/lib/progress";
import { currentProgress } from "@/lib/progress-store";
import { createLessonVideoPlayer } from "@/components/mdx/VideoPlayer";
import { LessonTableOfContents } from "@/components/course/LessonTableOfContents";
import { PortalBreadcrumbs } from "@/components/portal/PortalBreadcrumbs";
import { extractLessonTocItems, type LessonTocItem } from "@/lib/mdx-lesson-toc";
import { compileLessonMdxContent, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { loadOfferingResources } from "@/lib/offering-resources";
import { loadOfferingVideos } from "@/lib/offering-videos";
import {
  findLessonMeta,
  findLessonModule,
  getLessonNeighbors,
  loadLessonSource,
  loadOffering,
} from "@/lib/offerings";
import { stripDuplicateTitleHeading } from "@/lib/mdx-lesson-title";
import { isSafeSlug } from "@/lib/slug";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { hasRuNotes } from "@/lib/ru-notes";
import { canEditOffering, getCurrentUserEmail, loadOfferingForViewer, mayViewOffering, requireOfferingAccess } from "@/lib/authz";
import { lessonLiveNoteSource, lessonLiveSession, moduleRecordingAssetId, viewerLesson, viewerLessonRecordings } from "@/lib/lesson-access";
import { releaseLabel } from "@/components/course/ReleaseBadge";
import { LiveSessionCard } from "@/components/course/LiveSessionCard";
import { liveForViewer } from "@/lib/zoom-join";
import { googleCalendarUrl } from "@/lib/live-sessions";
import { currentReaderScope } from "@/lib/reader-scope";
import { requestOrigin } from "@/lib/request-origin";

type Props = {
  params: Promise<{ offeringSlug: string; lessonSlug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { offeringSlug, lessonSlug } = await params;
  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { title: "Not found" };
  }
  if (!(await mayViewOffering(offeringSlug))) return { title: "Course" };
  try {
    const { offering } = await loadOfferingForViewer(offeringSlug);
    const hit = findLessonMeta(offering, lessonSlug);
    if (!hit) return { title: "Lesson not found" };
    return { title: `${hit.title} · ${offering.title}` };
  } catch {
    return { title: "Offering not found" };
  }
}

/** Who is asking for a Zoom link: the team (raw role, even when viewing as a student) never registers. */
async function viewerForZoom(offeringSlug: string): Promise<{ email: string; isTeam: boolean }> {
  const email = (await getCurrentUserEmail()) ?? "";
  return { email, isTeam: !email || canEditOffering(email, offeringSlug) };
}

export default async function LessonPage({ params }: Props) {
  const { offeringSlug, lessonSlug } = await params;

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    notFound();
  }
  await requireOfferingAccess(offeringSlug);

  // Students get only released pages, so a draft or scheduled page is "not found" for them (#48).
  // The same check guards renewing a video link (lib/video-link-renew.ts).
  const viewer = await viewerLesson(offeringSlug, lessonSlug);
  if (!viewer) notFound();
  const { offering, canEdit, lesson: hit } = viewer;

  let source: string;
  try {
    // The page shows the title as <h1>; drop a leading "# <title>" in the file so it isn't doubled.
    source = stripDuplicateTitleHeading(loadLessonSource(offeringSlug, hit.moduleSlug, lessonSlug), hit.title);
  } catch {
    notFound();
  }

  let videos;
  try {
    videos = loadOfferingVideos(offeringSlug);
  } catch {
    notFound();
  }

  let resources;
  try {
    resources = loadOfferingResources(offeringSlug);
  } catch {
    notFound();
  }

  const mdxSource = prepareLessonMdxSource(source, offeringSlug);

  let tocItems: LessonTocItem[] = [];
  try {
    tocItems = await extractLessonTocItems(mdxSource);
  } catch {
    tocItems = [];
  }

  // Limited recordings (#37): checked here, where Bunny links are signed, not only in the UI.
  const recordings = await viewerLessonRecordings(offeringSlug, offering, canEdit);

  const content = await compileLessonMdxContent({
    offeringSlug,
    lessonSlug,
    source,
    videos,
    resources,
    recordings,
  });

  const { prev, next } = getLessonNeighbors(offering, lessonSlug);

  // The live lesson's recording (offering.yaml `modules[].video`) leads its first page. Same signed,
  // customer-scoped player as <VideoPlayer> in MDX; this route already checked enrollment.
  const where = findLessonModule(offering, lessonSlug);
  // Nothing is shown until videos.yaml has the entry (e.g. before the session is recorded).
  // The video-link renewal (lib/lesson-videos.ts) allows exactly what these helpers render.
  const recordingId = moduleRecordingAssetId(offering, lessonSlug, videos);
  // createLessonVideoPlayer returns a hook-free render function; call it for an element.
  const recording = recordingId ? createLessonVideoPlayer(videos, offeringSlug, recordings, lessonSlug)({ assetId: recordingId }) : null;

  // The live session leads the lesson's first page until it ends (#60). Zoom details come from the
  // raw offering.yaml, on the server, after requireOfferingAccess above; the viewer offering has none.
  const rawSession = lessonLiveSession(offeringSlug, offering, lessonSlug);
  // With Zoom registration (#68), each student's own link; the team gets a note instead.
  const viewerLive = rawSession ? await liveForViewer(offeringSlug, rawSession.live, await viewerForZoom(offeringSlug)) : null;
  const session = rawSession && viewerLive ? { ...rawSession, live: viewerLive.live } : null;
  let liveNote = null;
  let noteSource: string | null = null;
  if (session && where) {
    // Optional <lesson folder>/live.mdx: explanations for the session (what to read first, homework).
    noteSource = lessonLiveNoteSource(offeringSlug, where.module.slug);
    if (noteSource) liveNote = await compileLessonMdxContent({ offeringSlug, lessonSlug, source: noteSource, videos, resources, recordings });
  }

  // "Continue" on the course page leads back here (#294).
  await rememberLastPage(offeringSlug, hit);
  // The dated record of course use (#395). Like the line above, written after the page is sent.
  await logPageOpened(offeringSlug, hit);

  // Calculator values saved in the browser belong to this account (#334), in the live note too.
  const inputsScope = await currentReaderScope();

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 lg:py-12">
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_220px] lg:gap-10 xl:grid-cols-[minmax(0,1fr)_260px]">
        <main className="mx-auto min-w-0 max-w-3xl lg:mx-0">
          <PortalBreadcrumbs
            items={[
              { label: "Dashboard", href: "/dashboard" },
              { label: offering.title, href: `/offerings/${offeringSlug}` },
              { label: hit.title },
            ]}
          />
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-zinc-900">
            {hit.title}
          </h1>
          {hit.release ? (
            <p role="note" className="mt-3 rounded-md border border-dashed border-current px-3 py-2 text-sm opacity-80" data-release={hit.release.state}>
              {releaseLabel(hit.release)}: only owners and editors can see this page.
              {hit.release.state === "draft" ? " Remove draft: true in offering.yaml to publish it." : " Students can open it from that moment."}
            </p>
          ) : null}
          {hasRuNotes(source) || (noteSource && hasRuNotes(noteSource)) ? <RuNotesToggle className="mt-3" /> : null}
          {session && where ? (
            <LiveSessionCard
              live={session.live}
              state={session.state}
              note={liveNote ? <LegacyInputsProvider scope={inputsScope}>{liveNote}</LegacyInputsProvider> : null}
              joinNote={viewerLive?.joinNote}
              log={{ offering: offeringSlug, lesson: lessonSlug }}
              calendar={{
                googleUrl: googleCalendarUrl({
                  offeringSlug,
                  offeringTitle: offering.title,
                  siteOrigin: await requestOrigin(),
                  // The raw session: a personal Zoom link (#68) must never go into a calendar event.
                  session: { moduleSlug: where.module.slug, title: where.module.title, firstPage: lessonSlug, live: rawSession!.live },
                  withZoom: true,
                }),
                icsUrl: `/offerings/${offeringSlug}/calendar?lesson=${where.module.slug}`,
              }}
            />
          ) : null}
          {recording ? (
            <section aria-label="Session recording" className="mt-6" data-session-recording={recordingId}>
              {recording}
            </section>
          ) : null}
          <SelfTestResultsProvider value={{ offering: offeringSlug, page: lessonSlug, results: resultsFor(await currentSelfTestResults(), offeringSlug), save: saveSelfTestResultAction }}>
            <article className="lesson-mdx mt-10"><LegacyInputsProvider scope={inputsScope}>{content}</LegacyInputsProvider></article>
          </SelfTestResultsProvider>
          <MarkDoneButton offering={offeringSlug} page={lessonSlug} done={pagesOf(await currentProgress(), offeringSlug).includes(lessonSlug)} />
          <p className="mt-8 text-sm text-zinc-600">
            Questions about this lesson?{" "}
            <Link href={`/offerings/${offeringSlug}/help?page=${lessonSlug}#ask`} className="font-medium text-zinc-900 underline underline-offset-2" data-ask-about-lesson>
              Ask the course team
            </Link>
          </p>
          <LessonPager courseSlug={offeringSlug} prev={prev} next={next} />
        </main>
        <aside className="hidden lg:block">
          <div className="sticky top-24 pt-2">
            <LessonTableOfContents items={tocItems} />
          </div>
        </aside>
      </div>
    </div>
  );
}
