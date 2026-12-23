"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import { serverFailureMessage } from "@/lib/drafts/publish-messages";

/**
 * A button for a change to published files, such as hiding or deleting a page: it says what will
 * happen and asks first. While the change runs the button is off, so a double click makes one.
 */
export function ConfirmActionButton({
  action,
  label,
  busyLabel,
  question,
  danger = false,
  disabled = false,
  accessibleName,
}: {
  /** A server action with its arguments bound; it checks the caller's rights itself. */
  action: () => Promise<DraftMutationResult>;
  label: string;
  busyLabel: string;
  /** What the change does, asked before it is made; none for a change that is easily undone. */
  question?: string;
  danger?: boolean;
  disabled?: boolean;
  /** The label with what it is about, where a page has many of these buttons. */
  accessibleName?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<DraftMutationResult | null>(null);

  function run() {
    if (question && !window.confirm(question)) return;
    setResult(null);
    startTransition(async () => {
      let r: DraftMutationResult;
      try {
        r = await action();
      } catch (e) {
        r = { ok: false, error: serverFailureMessage("The server request", e) };
      }
      setResult(r);
      if (r.ok) router.refresh();
    });
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={run}
        disabled={disabled || pending}
        aria-label={accessibleName}
        className={`text-xs font-medium underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50 ${danger ? "text-red-700 hover:text-red-900" : "text-zinc-600 hover:text-zinc-900"}`}
      >
        {pending ? busyLabel : label}
      </button>
      {result ? <ActionResult result={result} /> : null}
    </span>
  );
}

/** What the server answered, shown next to the control that was pressed. */
export function ActionResult({ result }: { result: DraftMutationResult }) {
  return result.ok ? (
    <span role="status" className="block max-w-prose whitespace-pre-line text-xs text-emerald-800">
      {[result.message ?? "Done.", result.warnings].filter(Boolean).join("\n\n")}
    </span>
  ) : (
    <span role="alert" className="block max-w-prose whitespace-pre-line text-xs text-red-700">
      {result.error}
    </span>
  );
}
