import type { DraftStatus } from "@/lib/drafts/draft-status";
import { shortHash, staleDraftWarning } from "@/lib/drafts/draft-status-text";

/** What the text of the editor is: the draft, with its versions, or the published file. */
export function DraftStatusSection({ status }: { status: DraftStatus }) {
  const warning = staleDraftWarning(status);
  return (
    <section
      aria-label="Draft status"
      className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-800 shadow-sm"
    >
      <p className="font-medium text-zinc-900">Source</p>
      <p className="mt-1 text-zinc-600">
        {status.hasDraft ? (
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
      {status.hasDraft ? (
        <dl className="mt-3 grid gap-2 text-xs text-zinc-600 sm:grid-cols-2">
          <div>
            <dt className="font-medium text-zinc-500">Draft updated</dt>
            <dd>{status.updatedAt}</dd>
          </div>
          <div>
            <dt className="font-medium text-zinc-500">Draft author</dt>
            <dd>{status.updatedBy}</dd>
          </div>
          <div>
            <dt className="font-medium text-zinc-500">Published hash (current)</dt>
            <dd className="font-mono">{shortHash(status.currentHash)}</dd>
          </div>
          <div>
            <dt className="font-medium text-zinc-500">Draft base hash</dt>
            <dd className="font-mono">{status.baseHash ? shortHash(status.baseHash) : "— (save draft again)"}</dd>
          </div>
        </dl>
      ) : null}
      {warning ? (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">{warning}</p>
      ) : null}
    </section>
  );
}
