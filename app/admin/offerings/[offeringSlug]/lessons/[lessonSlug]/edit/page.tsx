import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { AdminMdxDraftEditor } from "@/components/admin/AdminMdxDraftEditor";
import { EditorNotice } from "@/components/admin/EditorNotice";
import { OthersDraftsPanel } from "@/components/admin/OthersDraftsPanel";
import { othersDrafts } from "@/lib/others-drafts";
import { canAdminMutateOffering, canAdminPublishOffering, offeringDraftAuthors } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { createDraftRepository, getDraftStatus } from "@/lib/drafts";
import { draftSaveStoragePhrase } from "@/lib/drafts/deployment-policy";
import { gitPublishTarget, publishDisabledReasonFor } from "@/lib/drafts/git-publish";
import type { LessonMdxPreviewSerialization } from "@/lib/mdx-lesson-preview-serialize";
import { serializeLessonMdxPreviewHtml } from "@/lib/mdx-lesson-preview-serialize";
import { loadOfferingResources } from "@/lib/offering-resources";
import { loadOfferingVideos } from "@/lib/offering-videos";
import { findLessonMeta, getLessonFilePath, loadLessonSource, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  params: Promise<{ offeringSlug: string; lessonSlug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { offeringSlug, lessonSlug } = await params;
  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    return { title: "Edit draft · Admin" };
  }
  try {
    const offering = loadOffering(offeringSlug);
    const hit = findLessonMeta(offering, lessonSlug);
    if (!hit) return { title: "Edit draft · Admin" };
    return { title: `Edit draft · ${hit.title}` };
  } catch {
    return { title: "Edit draft · Admin" };
  }
}

function loadRegistriesSafe(offeringSlug: string) {
  let videos = {};
  let resources = {};
  try {
    videos = loadOfferingVideos(offeringSlug);
  } catch {
    videos = {};
  }
  try {
    resources = loadOfferingResources(offeringSlug);
  } catch {
    resources = {};
  }
  return { videos, resources };
}

export default async function AdminLessonDraftEditPage({ params }: Props) {
  const { offeringSlug, lessonSlug } = await params;

  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) {
    notFound();
  }

  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateOffering(email, offeringSlug)) {
    forbidden();
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }

  const hit = findLessonMeta(offering, lessonSlug);
  if (!hit) {
    notFound();
  }

  let repo;
  try {
    repo = createDraftRepository();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return (
      <main className="max-w-xl">
        <p className="text-sm font-medium text-red-800">Draft backend misconfigured</p>
        <p className="mt-2 text-sm text-red-700">{msg}</p>
      </main>
    );
  }

  const publishedSource = loadLessonSource(offeringSlug, hit.moduleSlug, lessonSlug);
  const draftTarget = {
    kind: "offeringLesson" as const,
    parentSlug: offeringSlug,
    pageOrLessonSlug: lessonSlug,
  };

  const draft = await repo.getDraft(draftTarget, email);

  const draftStatus = await getDraftStatus(draftTarget, email, publishedSource, repo);
  // Owners see and publish what editors saved (#7).
  const others = canAdminPublishOffering(email, offeringSlug) ? await othersDrafts(repo, draftTarget, offeringDraftAuthors(offeringSlug), email, publishedSource) : [];

  // Editors save and discard drafts; only owners publish (#7).
  const filePath = getLessonFilePath(offeringSlug, hit.moduleSlug, lessonSlug);
  const publishMode = gitPublishTarget(filePath) ? ("git" as const) : ("local" as const);
  const sourceBlocked = publishDisabledReasonFor(filePath);
  const publishBlockedReason = sourceBlocked ?? (canAdminPublishOffering(email, offeringSlug) ? null : "Only owners can publish. Save your draft and ask an owner to publish it.");
  const storagePhrase = draftSaveStoragePhrase();
  const publishNote =
    publishMode === "git"
      ? "Publish commits it to the course repository; it goes live with the next deploy (about 15 minutes)."
      : (publishBlockedReason ?? "Publish writes it back to content/ on this server (local development or self-hosting).");

  const editorSource = draft?.source ?? publishedSource;
  const { videos, resources } = loadRegistriesSafe(offeringSlug);

  const initialPreview: LessonMdxPreviewSerialization = await serializeLessonMdxPreviewHtml({
    offeringSlug,
    source: editorSource,
    videos,
    resources,
  });

  return (
    <main>
      <nav className="text-sm text-zinc-600">
        <Link href="/admin/offerings" className="hover:text-zinc-900">
          Offerings
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <Link href={`/admin/offerings/${offeringSlug}`} className="hover:text-zinc-900">
          {offering.title}
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <span className="text-zinc-900">Edit draft · {hit.title}</span>
      </nav>

      <h1 className="mt-4 text-2xl font-bold tracking-tight text-zinc-900">Edit lesson draft</h1>
      <p className="mt-1 text-sm text-zinc-600">{hit.title}</p>
      <dl className="mt-4 grid gap-2 text-xs text-zinc-600 sm:grid-cols-3">
        <div>
          <dt className="font-medium text-zinc-500">Offering</dt>
          <dd>{offeringSlug}</dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-500">Lesson slug</dt>
          <dd>{lessonSlug}</dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-500">Module</dt>
          <dd>{hit.moduleSlug}</dd>
        </div>
      </dl>

      <p className="mt-4 text-sm text-zinc-600">
        {draft ? (
          <>
            Showing your saved <span className="font-medium text-zinc-800">draft</span> (updated{" "}
            {draft.updatedAt}).{" "}
            <Link
              href={`/admin/offerings/${offeringSlug}/lessons/${lessonSlug}/preview`}
              className="text-emerald-700 underline-offset-2 hover:underline"
            >
              Preview-only page
            </Link>{" "}
            always starts from published Git source.
            {" "}
            {publishNote}
          </>
        ) : (
          <>
            No draft yet — textarea shows published source. Save draft snapshots the published body hash in{" "}
            <span className="font-medium text-zinc-800">{storagePhrase}</span>.
            {" "}
            {publishNote}
          </>
        )}
      </p>

      <div className="mt-10">
        <EditorNotice key={`${offeringSlug}/${lessonSlug}`}>
          <AdminMdxDraftEditor
            key={`${draft ? `draft:${draft.updatedAt}` : "published"}:${draftStatus.currentHash}:${draftStatus.baseHash ?? "nobase"}`}
            variant="lesson"
            offeringSlug={offeringSlug}
            lessonSlug={lessonSlug}
            initialSource={editorSource}
            initialPreview={initialPreview}
            draftStatus={draftStatus}
            localPublishDisabledReason={publishBlockedReason}
            publishMode={publishMode}
            helpText={
              `Save draft stores YAML-frontmatter in ${storagePhrase} with a base hash of the published file (Phase 3B). ` +
              (publishMode === "git"
                ? "Publish commits this file to the course repository; it goes live with the next deploy (about 15 minutes). If the file changed there in the meantime, nothing is published. "
                : sourceBlocked
                  ? `${sourceBlocked} `
                  : "Publish overwrites this file on this server when the hash still matches (local development or self-hosting; no Git commit). ") +
              "See docs/admin-authoring.md."
            }
          />
        </EditorNotice>
      </div>
      <OthersDraftsPanel variant="lesson" offeringSlug={offeringSlug} lessonSlug={lessonSlug} drafts={others} publishDisabledReason={sourceBlocked} publishMode={publishMode} />
    </main>
  );
}
