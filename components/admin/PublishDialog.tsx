"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { DraftMutationResult, PublishSummaryResult } from "@/lib/draft-action-result";
import { serverFailureMessage } from "@/lib/drafts/publish-messages";
import type { CalculatorChange, PublishSummary } from "@/lib/drafts/publish-summary";

export type PublishMode = "git" | "local";

/** Hashes of the texts the owner was shown; publishing refuses any other. */
export type ShownTexts = { sourceHash?: string; publishedHash?: string };

const WHAT_HAPPENS: Record<PublishMode, string> = {
  git: "Publishing commits the draft to the course repository and deletes the draft. It goes live with the next deploy, in about 15 minutes.",
  local: "Publishing overwrites the published file on this server and deletes the draft. It does not create a Git commit.",
};

const lineCount = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;

function linesText({ added, removed, atMost }: PublishSummary["lines"]): string {
  if (!added && !removed) return "No lines change.";
  return `${atMost ? "Up to " : ""}${lineCount(added)} added, ${removed} removed.`;
}

function calculatorText(c: CalculatorChange): string {
  return `${c.change[0]!.toUpperCase()}${c.change.slice(1)}: ${c.name} (${c.change === "removed" ? "was at " : ""}line ${c.line})`;
}

/** The summary itself (lib/drafts/publish-summary.ts), without the dialog around it. */
export function PublishSummaryView({ summary: s }: { summary: PublishSummary }) {
  return (
    <div className="space-y-4">
      <dl className="space-y-3">
        <div>
          <dt className="font-medium text-zinc-900">Replaces “{s.title}”</dt>
          <dd className="mt-1 break-words text-zinc-700">
            <code className="text-xs">{s.file}</code>
            {s.repo ? <> in {s.repo}</> : null}
          </dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-900">Text</dt>
          <dd className="mt-1 text-zinc-700">{linesText(s.lines)}</dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-900">Calculators</dt>
          <dd className="mt-1 text-zinc-700">
            {s.calculators === null ? (
              "Could not be compared, because the page or the draft has a syntax error."
            ) : s.calculators.length === 0 ? (
              "None added, changed or removed."
            ) : (
              <ul className="list-disc space-y-1 pl-5">
                {s.calculators.map((c, i) => (
                  <li key={i} className="break-words">
                    {calculatorText(c)}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
      {s.check === null ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
          The content check could not run. You can still publish; open the page once it is live to see that everything shows.
        </p>
      ) : (
        <>
          <Findings
            title="Correct these mistakes first: save the draft again, then publish."
            findings={s.check.errors}
            className="border-red-200 bg-red-50 text-red-900"
          />
          <Findings title="Worth a look, but these don’t stop publishing:" findings={s.check.warnings} className="border-amber-200 bg-amber-50 text-amber-950" />
          {s.check.errors.length + s.check.warnings.length === 0 ? <p className="text-zinc-700">The content check found nothing to correct.</p> : null}
        </>
      )}
      {s.source !== undefined ? (
        <div>
          <p className="text-zinc-700">This draft was saved again after you opened the page. This summary is of the new text:</p>
          <details className="mt-1">
            <summary className="cursor-pointer text-zinc-700">Show source</summary>
            <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded border border-zinc-200 bg-white p-2 text-xs">{s.source}</pre>
          </details>
        </div>
      ) : null}
    </div>
  );
}

function Findings({ title, findings, className }: { title: string; findings: string[]; className: string }) {
  if (!findings.length) return null;
  return (
    <div className={`rounded-md border px-3 py-2 ${className}`}>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {findings.map((f, i) => (
          <li key={i} className="break-words">
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

type Phase =
  | { kind: "loading" }
  | { kind: "summary"; summary: PublishSummary }
  /** No summary, but publishing may work: a plain confirmation. */
  | { kind: "plain"; reason: string }
  /** Publishing would be refused too. */
  | { kind: "refused"; error: string };

/**
 * Asks before publishing: first gets the summary of what will change, then publishes exactly the
 * texts it was made of. When either changed in the meantime, it says so and shows a new summary.
 * Mount it to open it; `onClose` runs when it is closed either way.
 */
export function PublishDialog({
  title,
  mode,
  note,
  summarize,
  publish,
  onPublished,
  onClose,
}: {
  title: string;
  mode: PublishMode;
  note?: string | null;
  summarize: () => Promise<PublishSummaryResult>;
  /** Without `shown` there was no summary. */
  publish: (shown?: ShownTexts) => Promise<DraftMutationResult>;
  onPublished: (result: Extract<DraftMutationResult, { ok: true }>) => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [publishing, setPublishing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [newSummary, setNewSummary] = useState(false);

  // The browser's own "close" event can come a frame late, when the owner may have opened a new
  // dialog already. So closing it here tells the parent at once, and the event only counts for Escape.
  const closed = useRef(false);
  function finish() {
    if (closed.current) return;
    closed.current = true;
    onClose();
  }
  function close() {
    dialog.current?.close(); // gives the focus back
    finish();
  }

  function load(): Promise<void> {
    return summarize().then(
      (r) => setPhase(r.ok ? { kind: "summary", summary: r.summary } : { kind: "refused", error: r.error }),
      (e: unknown) => setPhase({ kind: "plain", reason: e instanceof Error && e.message ? ` (${e.message})` : "" })
    );
  }

  const open = useEffectEvent(() => {
    dialog.current?.showModal();
    heading.current?.focus();
    void load();
  });
  useEffect(() => {
    open();
  }, []);

  async function confirm() {
    if (publishing) return;
    setPublishing(true);
    setProblem(null);
    try {
      const r = await publish(phase.kind === "summary" ? { sourceHash: phase.summary.sourceHash, publishedHash: phase.summary.publishedHash } : undefined);
      if (r.ok) {
        onPublished(r);
        close();
        return;
      }
      setProblem(r.error);
      setNewSummary(r.changed === true);
      if (r.changed) {
        setPhase({ kind: "loading" });
        heading.current?.focus();
        await load();
      }
    } catch (e) {
      setProblem(serverFailureMessage("Publishing", e));
      setNewSummary(false);
    } finally {
      setPublishing(false);
    }
  }

  // Chromium lets `cancel` be prevented only once in a row, so while publishing the key itself is
  // stopped. On the document: after a click on the dialog's text no element in it has the focus.
  useEffect(() => {
    if (!publishing) return;
    const stop = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault();
    };
    document.addEventListener("keydown", stop);
    return () => document.removeEventListener("keydown", stop);
  }, [publishing]);

  const canPublish = phase.kind === "plain" || (phase.kind === "summary" && !phase.summary.check?.errors.length);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      // Escape: not while the answer is on its way (see also the effect above).
      onCancel={(e) => {
        if (publishing) e.preventDefault();
      }}
      onClose={finish}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl flex-col rounded-xl border border-zinc-200 bg-white p-0 text-sm text-zinc-800 shadow-xl backdrop:bg-black/40 open:flex"
    >
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 pt-5 pb-4">
        <h2 ref={heading} id={id} tabIndex={-1} className="break-words text-lg font-semibold text-zinc-900 outline-none">
          {title}
        </h2>
        {problem ? (
          <p role="alert" className="whitespace-pre-line rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
            {problem}
            {newSummary && phase.kind === "summary" ? " This is a new summary." : ""}
          </p>
        ) : null}
        <div aria-live="polite" aria-busy={phase.kind === "loading"}>
          {phase.kind === "loading" ? (
            <p className="text-zinc-600">Checking what will change…</p>
          ) : phase.kind === "summary" ? (
            <PublishSummaryView summary={phase.summary} />
          ) : phase.kind === "refused" ? (
            <p className="whitespace-pre-line">{phase.error}</p>
          ) : (
            <p>The summary of what will change could not be prepared{phase.reason}. You can still publish without it.</p>
          )}
        </div>
        {canPublish ? (
          <>
            {note ? <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">{note}</p> : null}
            <p className="text-zinc-600">{WHAT_HAPPENS[mode]}</p>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 px-5 py-3">
        <button
          type="button"
          onClick={() => {
            if (!publishing) close();
          }}
          aria-disabled={publishing}
          className="rounded-lg border border-zinc-300 bg-white px-4 py-2 font-medium text-zinc-800 hover:bg-zinc-50 aria-disabled:opacity-60"
        >
          {canPublish || phase.kind === "loading" ? "Cancel" : "Close"}
        </button>
        {canPublish ? (
          <button
            type="button"
            onClick={() => void confirm()}
            aria-disabled={publishing}
            className="rounded-lg border border-emerald-700 bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800 aria-disabled:opacity-60"
          >
            {publishing ? "Publishing…" : phase.kind === "plain" ? "Publish without a summary" : "Publish"}
          </button>
        ) : null}
      </div>
    </dialog>
  );
}
