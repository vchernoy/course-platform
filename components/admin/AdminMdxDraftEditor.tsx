"use client";

import { InsertStarter } from "@/components/admin/InsertStarter";
import { LiveActivePreview } from "@/components/admin/LiveActivePreview";
import { PublishDialog } from "@/components/admin/PublishDialog";
import { ActiveDocumentClient } from "@/components/mdx/ActiveDocumentClient";

import { askActiveBlock, type ActiveBlockPage } from "@/lib/active-block-preview";
import { previewLessonMdxAction } from "@/lib/admin-preview-lesson-action";
import { previewSiteMdxAction } from "@/lib/admin-preview-site-action";
import {
  discardLessonDraftAction,
  publishLessonDraftLocally,
  saveLessonDraftAction,
  summarizeLessonDraftAction,
} from "@/lib/draft-lesson-actions";
import {
  discardSitePageDraftAction,
  publishSitePageDraftLocally,
  saveSitePageDraftAction,
  summarizeSitePageDraftAction,
} from "@/lib/draft-site-actions";
import type { DraftMutationResult, SeenTexts } from "@/lib/draft-action-result";
import type { DraftStatus } from "@/lib/drafts/draft-status";
import { CONFLICT_MSG, serverFailureMessage } from "@/lib/drafts/publish-messages";
import { useRouter } from "next/navigation";
import { PYTHON_ASSET_PATH } from "@/lib/site-python-assets";
import { useEffect, useRef, useState, useTransition } from "react";

export type AdminMdxPreviewResult =
  | { ok: true; html: string; highlightPython?: true }
  | { ok: false; error: string };

/** As `hashPublishedMdxSource` (lib/drafts/source-hash.ts). Undefined where the browser can't, on plain http. */
async function sha256(text: string): Promise<string | undefined> {
  const digest = await globalThis.crypto?.subtle?.digest("SHA-256", new TextEncoder().encode(text));
  return digest && Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function shortHash(hex: string): string {
  if (hex.length <= 12) return hex;
  return `${hex.slice(0, 8)}…${hex.slice(-4)}`;
}

export type AdminMdxDraftEditorProps =
  | {
      variant: "lesson";
      offeringSlug: string;
      lessonSlug: string;
      initialSource: string;
      initialPreview: AdminMdxPreviewResult;
      draftStatus: DraftStatus;
      /** When set, Publish locally is unavailable (must match server action message). */
      localPublishDisabledReason?: string | null;
      /** "git": Publish commits to the course repository (lib/drafts/git-publish.ts). */
      publishMode?: "git" | "local";
      previewLabel?: string;
      sourceHeading?: string;
      helpText: string;
    }
  | {
      variant: "site";
      pythonPreviewAllowed?: boolean;
      siteSlug: string;
      pageSlug: string;
      initialSource: string;
      initialPreview: AdminMdxPreviewResult;
      draftStatus: DraftStatus;
      localPublishDisabledReason?: string | null;
      /** "git": Publish commits to the course repository (lib/drafts/git-publish.ts). */
      publishMode?: "git" | "local";
      previewLabel?: string;
      sourceHeading?: string;
      helpText: string;
    };

/** The server's text that the text in the editor builds on, and the published text (its hash) under that. */
type BuiltOn = { source: string; publishedHash: string | null };

/**
 * After a save, a publish and a discard the page refreshes and sends another version of the draft.
 * The editor stays in place (its `key` is the page, never the version), so the cursor stays too, and
 * it takes over the server's text only when it holds nothing newer.
 */
export function AdminMdxDraftEditor(props: AdminMdxDraftEditorProps) {
  const {
    initialSource,
    initialPreview,
    draftStatus,
    previewLabel = "Preview",
    sourceHeading = "MDX source",
    helpText,
    localPublishDisabledReason = null,
    publishMode = "local",
  } = props;

  const router = useRouter();
  const [mdx, setMdx] = useState(initialSource);
  const sent: BuiltOn = { source: initialSource, publishedHash: draftStatus.hasDraft ? draftStatus.baseHash : draftStatus.currentHash };
  const [saved, setSaved] = useState(sent);
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState<AdminMdxPreviewResult>(initialPreview);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"ok" | "err">("ok");
  const [pending, startTransition] = useTransition();
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const version = `${draftStatus.updatedAt}:${draftStatus.currentHash}:${draftStatus.baseHash}`;
  const [shownVersion, setShownVersion] = useState(version);
  if (version !== shownVersion) {
    setShownVersion(version);
    setPreview(initialPreview);
    const newer = mdx !== saved.source;
    if (!newer) setMdx(initialSource);
    // Unsaved text that doesn't build on what the server has now (another tab saved, say) keeps its
    // old `saved`: that is how the next save finds out and asks before it replaces the other text.
    if (!newer || initialSource === saved.source || initialSource === mdx) setSaved(sent);
  }

  // Closing the tab asks first. So does the refresh after a save or a publish when it has to load the
  // whole page, because the site was deployed again since this tab was opened.
  const unsaved = mdx !== saved.source;
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  const page: ActiveBlockPage =
    props.variant === "lesson"
      ? { collection: "offerings", slug: props.offeringSlug, page: props.lessonSlug }
      : { collection: "sites", slug: props.siteSlug, page: props.pageSlug };
  const editingDraft = draftStatus.hasDraft;
  const publishDisabledInUi =
    !!localPublishDisabledReason ||
    !draftStatus.hasDraft ||
    draftStatus.isStale ||
    draftStatus.baseHash === null;

  function showFailure(err: unknown) {
    setNoticeTone("err");
    setNotice(serverFailureMessage("The server request", err));
  }

  function runPreview(highlightPython = false) {
    setNotice(null);
    startTransition(() => {
      const promise =
        props.variant === "lesson"
          ? previewLessonMdxAction(props.offeringSlug, props.lessonSlug, mdx)
          : previewSiteMdxAction(props.siteSlug, props.pageSlug, mdx, highlightPython);
      void promise.then(setPreview, (err: unknown) => setPreview({ ok: false, error: serverFailureMessage("Preview", err) }));
    });
  }

  function runSave() {
    setNotice(null);
    const save = (seen?: SeenTexts): Promise<DraftMutationResult> =>
      props.variant === "lesson"
        ? saveLessonDraftAction(props.offeringSlug, props.lessonSlug, mdx, seen)
        : saveSitePageDraftAction(props.siteSlug, props.pageSlug, mdx, seen);
    async function run() {
      const sourceHash = await sha256(saved.source);
      let r = await save(sourceHash === undefined ? undefined : { sourceHash, publishedHash: saved.publishedHash });
      if (!r.ok && r.changed) {
        if (!window.confirm(`${r.error}\n\nSave the text of this editor in its place?`)) {
          setNoticeTone("err");
          setNotice(`Not saved. ${r.error} Your text is still here. To compare, open this page in another tab.`);
          return;
        }
        r = await save();
      }
      if (!r.ok) {
        setNoticeTone("err");
        setNotice(r.error);
        return;
      }
      // What was sent, not what is in the editor by now: newer text counts as unsaved.
      setSaved({ ...saved, source: mdx });
      setNoticeTone("ok");
      setNotice("Draft saved (not published).");
      // As a transition it keeps Publish disabled until the page has the new draft.
      startTransition(() => router.refresh());
    }
    startTransition(() => run().catch(showFailure));
  }

  function runDiscard() {
    if (!window.confirm("Discard your local draft for this page, and any text here that isn’t saved? Published content is unchanged.")) {
      return;
    }
    setNotice(null);
    startTransition(() => {
      const promise =
        props.variant === "lesson"
          ? discardLessonDraftAction(props.offeringSlug, props.lessonSlug)
          : discardSitePageDraftAction(props.siteSlug, props.pageSlug);
      // Returned, so Save stays off until the answer: a save in between would be shown as discarded.
      return promise.then((r) => {
        if (!r.ok) {
          setNoticeTone("err");
          setNotice(r.error);
          return;
        }
        // Nothing here is to be kept, so the refresh brings the published text.
        setMdx(initialSource);
        setSaved(sent);
        setNoticeTone("ok");
        setNotice("Draft discarded. Showing published source.");
        startTransition(() => router.refresh());
      }, showFailure);
    });
  }

  function published(r: { message?: string; warnings?: string }) {
    setNoticeTone("ok");
    const done = r.message ?? "Published locally: content MDX updated and draft removed.";
    setNotice(r.warnings ? `${done}\n\n${r.warnings}` : done);
    router.refresh();
  }

  return (
    <div className="space-y-8">
      {confirming ? (
        <PublishDialog
          title="Publish this draft?"
          mode={publishMode}
          note={!unsaved ? null : "The editor has changes that aren’t saved in the draft. They won’t be published: they stay in the editor, still unsaved. To publish them too, cancel and save the draft first."}
          summarize={() =>
            sha256(saved.source).then((seen) =>
              props.variant === "lesson"
                ? summarizeLessonDraftAction(props.offeringSlug, props.lessonSlug, undefined, seen)
                : summarizeSitePageDraftAction(props.siteSlug, props.pageSlug, undefined, seen)
            )
          }
          publish={(shown) =>
            props.variant === "lesson"
              ? publishLessonDraftLocally(props.offeringSlug, props.lessonSlug, undefined, shown?.sourceHash, shown?.publishedHash)
              : publishSitePageDraftLocally(props.siteSlug, props.pageSlug, undefined, shown?.sourceHash, shown?.publishedHash)
          }
          onPublished={published}
          onClose={() => setConfirming(false)}
        />
      ) : null}
      <section
        aria-label="Draft status"
        className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-800 shadow-sm"
      >
        <p className="font-medium text-zinc-900">Source</p>
        <p className="mt-1 text-zinc-600">
          {editingDraft ? (
            <>
              Editing <span className="font-medium text-zinc-800">local draft</span> (textarea reflects draft body when
              saved).
            </>
          ) : (
            <>
              Editing <span className="font-medium text-zinc-800">published file</span> from disk — save a draft to
              snapshot base hash for publish.
            </>
          )}
        </p>
        {draftStatus.hasDraft ? (
          <dl className="mt-3 grid gap-2 text-xs text-zinc-600 sm:grid-cols-2">
            <div>
              <dt className="font-medium text-zinc-500">Draft updated</dt>
              <dd>{draftStatus.updatedAt}</dd>
            </div>
            <div>
              <dt className="font-medium text-zinc-500">Draft author</dt>
              <dd>{draftStatus.updatedBy}</dd>
            </div>
            <div>
              <dt className="font-medium text-zinc-500">Published hash (current)</dt>
              <dd className="font-mono">{shortHash(draftStatus.currentHash)}</dd>
            </div>
            <div>
              <dt className="font-medium text-zinc-500">Draft base hash</dt>
              <dd className="font-mono">
                {draftStatus.baseHash ? shortHash(draftStatus.baseHash) : "— (save draft again)"}
              </dd>
            </div>
          </dl>
        ) : null}
        {draftStatus.hasDraft && draftStatus.isStale ? (
          <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            {draftStatus.baseHash ? CONFLICT_MSG : "Draft predates base-hash metadata. Save the draft again before publishing."}
          </p>
        ) : null}
      </section>

      {notice ? (
        <div
          role="status"
          className={
            noticeTone === "ok"
              ? "whitespace-pre-line rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
              : "whitespace-pre-line rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          }
        >
          {notice}
          {noticeTone === "ok" && unsaved ? "\n\nThe text below has newer changes that aren’t saved." : null}
        </div>
      ) : null}

      <section aria-labelledby="mdx-source-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="mdx-source-heading" className="text-lg font-semibold text-zinc-900">
            {sourceHeading}
          </h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runDiscard}
              disabled={pending}
              className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60"
            >
              Discard draft
            </button>
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setConfirming(true);
              }}
              disabled={pending || publishDisabledInUi}
              title={
                localPublishDisabledReason
                  ? localPublishDisabledReason
                  : publishDisabledInUi
                    ? draftStatus.hasDraft && draftStatus.isStale
                      ? CONFLICT_MSG
                      : "Save a draft with base hash before publishing."
                    : undefined
              }
              className="rounded-lg border border-emerald-600 bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {publishMode === "git" ? "Publish" : "Publish locally"}
            </button>
            <button
              type="button"
              onClick={runSave}
              disabled={pending}
              className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60"
            >
              Save draft
            </button>
            <button
              type="button"
              onClick={() => runPreview()}
              disabled={pending}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
            >
              {pending ? "Working…" : previewLabel}
            </button>
            {props.variant === "site" && props.pythonPreviewAllowed ? (
              <button type="button" disabled={pending} onClick={() => runPreview(true)} className="rounded-md border border-zinc-300 px-3 py-2 text-sm">
                Preview trusted Python code with colors
              </button>
            ) : null}
          </div>
        </div>
        <InsertStarter variant={props.variant} editorRef={editorRef} onInserted={setMdx} />
        <textarea
          ref={editorRef}
          name="mdx"
          value={mdx}
          onChange={(e) => setMdx(e.target.value)}
          spellCheck={false}
          className="mt-3 min-h-[220px] w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 font-mono text-xs leading-relaxed text-zinc-900 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30"
          aria-label="MDX source editor"
        />
        <LiveActivePreview editorRef={editorRef} source={mdx} renderOnServer={(source, selection) => askActiveBlock(page, source, selection)} />
        <p className="mt-2 text-xs text-zinc-500">{helpText}</p>
      </section>

      <section aria-labelledby="preview-heading">
        <h2 id="preview-heading" className="text-lg font-semibold text-zinc-900">
          Rendered preview
        </h2>
        {!preview.ok ? (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          >
            {preview.error}
          </div>
        ) : (
          <>
            <ActiveDocumentClient
              className="mt-4 rounded-xl border border-zinc-200 bg-white px-4 py-6 shadow-sm"
              html={preview.html}
              highlightPython={props.variant === "site" && props.pythonPreviewAllowed && preview.highlightPython === true}
            />
            {props.variant === "site" && props.pythonPreviewAllowed && preview.highlightPython === true ? (
              <a href={`${PYTHON_ASSET_PATH}/notices.txt`} className="mt-2 inline-block text-xs text-zinc-600 underline">Python syntax highlighting notices</a>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
