"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { publishLessonDraftLocally } from "@/lib/draft-lesson-actions";
import { publishSitePageDraftLocally } from "@/lib/draft-site-actions";
import { serverFailureMessage } from "@/lib/drafts/publish-messages";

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
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  if (props.drafts.length === 0) return null;

  function publish(author: string, sourceHash: string) {
    const how = props.publishMode === "git" ? "It's committed to the course repository and goes live with the next deploy (about 15 minutes)." : "This does not create a Git commit.";
    if (!window.confirm(`Publish ${author}'s draft over the published file and delete that draft? ${how}`)) return;
    setNotice(null);
    startTransition(() => {
      const p =
        props.variant === "lesson"
          ? publishLessonDraftLocally(props.offeringSlug, props.lessonSlug, author, sourceHash)
          : publishSitePageDraftLocally(props.siteSlug, props.pageSlug, author, sourceHash);
      void p.then((r) => {
        if (!r.ok) {
          setNotice({ ok: false, text: r.error });
          return;
        }
        const done = `Published ${author}'s draft.${r.message ? ` ${r.message}` : ""}`;
        // After a refresh the published draft, and with the last one this panel, is gone: keep warnings on screen.
        setNotice({ ok: true, text: r.warnings ? `${done}\n\n${r.warnings}\n\nReload the page to update this list.` : done });
        if (!r.warnings) router.refresh();
      }, (err: unknown) => setNotice({ ok: false, text: serverFailureMessage("Publishing", err) }));
    });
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
                disabled={pending || props.publishDisabledReason !== null || d.stale}
                onClick={() => publish(d.author, d.sourceHash)}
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
        <p role="status" className={`mt-2 whitespace-pre-line text-xs ${notice.ok ? "text-emerald-800" : "text-red-700"}`}>
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
