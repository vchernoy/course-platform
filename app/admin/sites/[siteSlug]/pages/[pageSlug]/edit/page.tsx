import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { AdminMdxDraftEditor } from "@/components/admin/AdminMdxDraftEditor";
import { EditorNotice } from "@/components/admin/EditorNotice";
import { OthersDraftsPanel } from "@/components/admin/OthersDraftsPanel";
import { othersDrafts } from "@/lib/others-drafts";
import { canAdminMutateSite, canAdminPublishSite, siteDraftAuthors } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { createDraftRepository, getDraftStatus } from "@/lib/drafts";
import { draftSaveStoragePhrase } from "@/lib/drafts/deployment-policy";
import { gitPublishTarget, publishDisabledReasonFor } from "@/lib/drafts/git-publish";
import type { SiteMdxPreviewSerialization } from "@/lib/mdx-site-preview-serialize";
import { serializeSiteMdxPreviewHtml } from "@/lib/mdx-site-preview-serialize";
import { listSitePageSlugs, loadSite, loadSitePageSource, sitePageFilePath } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  params: Promise<{ siteSlug: string; pageSlug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug, pageSlug } = await params;
  if (!isSafeSlug(siteSlug) || (pageSlug !== "index" && !isSafeSlug(pageSlug))) {
    return { title: "Edit draft · Admin" };
  }
  try {
    loadSite(siteSlug);
    const pages = listSitePageSlugs(siteSlug);
    if (!pages.includes(pageSlug)) return { title: "Edit draft · Admin" };
    return { title: `Edit draft · ${siteSlug} · ${pageSlug}` };
  } catch {
    return { title: "Edit draft · Admin" };
  }
}

export default async function AdminSitePageDraftEditPage({ params }: Props) {
  const { siteSlug, pageSlug } = await params;

  if (!isSafeSlug(siteSlug) || (pageSlug !== "index" && !isSafeSlug(pageSlug))) {
    notFound();
  }

  const email = await getCurrentUserEmail();
  if (!email || !canAdminMutateSite(email, siteSlug)) {
    forbidden();
  }

  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    notFound();
  }

  const pages = listSitePageSlugs(siteSlug);
  if (!pages.includes(pageSlug)) {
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

  const publishedSource = loadSitePageSource(siteSlug, pageSlug);
  const draftTarget = {
    kind: "sitePage" as const,
    parentSlug: siteSlug,
    pageOrLessonSlug: pageSlug,
  };

  const draft = await repo.getDraft(draftTarget, email);

  const draftStatus = await getDraftStatus(draftTarget, email, publishedSource, repo);
  // Owners see and publish what editors saved (#7).
  const others = canAdminPublishSite(email, siteSlug) ? await othersDrafts(repo, draftTarget, siteDraftAuthors(siteSlug), email, publishedSource) : [];

  // Editors save and discard drafts; only owners publish (#7).
  const filePath = sitePageFilePath(siteSlug, pageSlug);
  const publishMode = gitPublishTarget(filePath) ? ("git" as const) : ("local" as const);
  const sourceBlocked = publishDisabledReasonFor(filePath);
  const publishBlockedReason = sourceBlocked ?? (canAdminPublishSite(email, siteSlug) ? null : "Only owners can publish. Save your draft and ask an owner to publish it.");
  const storagePhrase = draftSaveStoragePhrase();
  const publishNote =
    publishMode === "git"
      ? "Publish commits it to the course repository; it goes live with the next deploy (about 15 minutes)."
      : (publishBlockedReason ?? "Publish writes it back to content/ on this server (local development or self-hosting).");

  const editorSource = draft?.source ?? publishedSource;

  const initialPreview: SiteMdxPreviewSerialization = await serializeSiteMdxPreviewHtml({
    siteSlug,
    source: editorSource,
  });

  const navTitle =
    pageSlug === "index"
      ? "Home"
      : site.navigation.find((n) => n.page === pageSlug)?.title ?? pageSlug;

  return (
    <main>
      <nav className="text-sm text-zinc-600">
        <Link href="/admin/sites" className="hover:text-zinc-900">
          Sites
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <Link href={`/admin/sites/${siteSlug}`} className="hover:text-zinc-900">
          {site.title}
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <span className="text-zinc-900">Edit draft · {navTitle}</span>
      </nav>

      <h1 className="mt-4 text-2xl font-bold tracking-tight text-zinc-900">Edit site page draft</h1>
      <p className="mt-1 text-sm text-zinc-600">
        {navTitle} (<code className="rounded bg-zinc-100 px-1 text-xs">{pageSlug}</code>)
      </p>

      <p className="mt-4 text-sm text-zinc-600">
        {draft ? (
          <>
            Showing your saved <span className="font-medium text-zinc-800">draft</span> (updated{" "}
            {draft.updatedAt}).{" "}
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
        <EditorNotice key={`${siteSlug}/${pageSlug}`}>
          <AdminMdxDraftEditor
            key={`${draft ? `draft:${draft.updatedAt}` : "published"}:${draftStatus.currentHash}:${draftStatus.baseHash ?? "nobase"}`}
            variant="site"
            siteSlug={siteSlug}
            pageSlug={pageSlug}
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
      <OthersDraftsPanel variant="site" siteSlug={siteSlug} pageSlug={pageSlug} drafts={others} publishDisabledReason={sourceBlocked} publishMode={publishMode} />
    </main>
  );
}
