"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PublishDialog } from "@/components/admin/PublishDialog";
import { publishLessonDraftLocally, summarizeLessonDraftAction } from "@/lib/draft-lesson-actions";
import { publishSitePageDraftLocally, summarizeSitePageDraftAction } from "@/lib/draft-site-actions";

/** `sourceHash`: what the owner reviews here; publishing refuses a newer save. */
export type OthersDraft = { author: string; updatedAt: string; source: string; sourceHash: string; stale: boolean };

/**
 * Drafts other admins saved for this lesson or page, for an owner to read and publish (#7): editors
 * save, owners publish. Shown only to people who may publish.
 */
export function OthersDraftsPanel(
  props: { drafts: OthersDraft[]; publishDisabledReason: string | null; publishMode?: "git" | "local" } & (
    | { variant: "lesson"; offeringSlug: string; lessonSlug: string }
    | { variant: "site"; siteSlug: string; pageSlug: string }
  )
) {
  const router = useRouter();
  const [confirming, setConfirming] = useState<{ author: string; sourceHash: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (props.drafts.length === 0) return null;

  function published(author: string, r: { message?: string; warnings?: string }) {
    const done = `Published ${author}'s draft.${r.message ? ` ${r.message}` : ""}`;
    // After a refresh the published draft, and with the last one this panel, is gone: keep warnings on screen.
    setNotice(r.warnings ? `${done}\n\n${r.warnings}\n\nReload the page to update this list.` : done);
    if (!r.warnings) router.refresh();
  }

  return (
    <section className="mt-8 rounded-lg border border-amber-200 bg-amber-50 p-4" aria-labelledby="others-drafts">
      <h2 id="others-drafts" className="text-sm font-semibold text-zinc-900">
        Drafts by other admins
      </h2>
      <ul className="mt-3 space-y-3">
        {props.drafts.map((d) => (
          <li key={d.author} className="text-sm text-zinc-700">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-zinc-900">{d.author}</span>
              <span className="text-xs text-zinc-500">updated {d.updatedAt}</span>
              {d.stale ? <span className="text-xs text-red-700">The published file changed since this draft was started.</span> : null}
              <button
                type="button"
                disabled={props.publishDisabledReason !== null || d.stale}
                onClick={() => {
                  setNotice(null);
                  setConfirming({ author: d.author, sourceHash: d.sourceHash });
                }}
                className="rounded bg-zinc-900 px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
              >
                Publish this draft
              </button>
            </div>
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-zinc-600">Show source</summary>
              <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-xs">{d.source}</pre>
            </details>
          </li>
        ))}
      </ul>
      {props.publishDisabledReason ? <p className="mt-2 text-xs text-zinc-600">{props.publishDisabledReason}</p> : null}
      {notice ? (
        <p role="status" className="mt-2 whitespace-pre-line text-xs text-emerald-800">
          {notice}
        </p>
      ) : null}
      {confirming ? (
        <PublishDialog
          title={`Publish ${confirming.author}'s draft?`}
          mode={props.publishMode ?? "local"}
          summarize={() =>
            props.variant === "lesson"
              ? summarizeLessonDraftAction(props.offeringSlug, props.lessonSlug, confirming.author, confirming.sourceHash)
              : summarizeSitePageDraftAction(props.siteSlug, props.pageSlug, confirming.author, confirming.sourceHash)
          }
          publish={(shown) => {
            // Without a summary, the text shown in this panel is the one the owner agrees to.
            const { sourceHash, publishedHash } = shown ?? { sourceHash: confirming.sourceHash };
            return props.variant === "lesson"
              ? publishLessonDraftLocally(props.offeringSlug, props.lessonSlug, confirming.author, sourceHash, publishedHash)
              : publishSitePageDraftLocally(props.siteSlug, props.pageSlug, confirming.author, sourceHash, publishedHash);
          }}
          onPublished={(r) => published(confirming.author, r)}
          onClose={() => setConfirming(null)}
        />
      ) : null}
    </section>
  );
}
