type Props = {
  /** A request is on its way: every button is off. */
  pending: boolean;
  /** Why the draft can't be published now, or null. */
  publishBlocked: string | null;
  /** "git": Publish makes a commit. */
  publishMode: "git" | "local";
  previewLabel: string;
  /** The page may show Python code in colors, which has a button of its own. */
  pythonAllowed: boolean;
  onDiscard: () => void;
  onPublish: () => void;
  onSave: () => void;
  onPreview: (highlightPython: boolean) => void;
};

/** The buttons above the text. */
export function EditorToolbar({ pending, publishBlocked, publishMode, previewLabel, pythonAllowed, onDiscard, onPublish, onSave, onPreview }: Props) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        onClick={onDiscard}
        disabled={pending}
        className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60"
      >
        Discard draft
      </button>
      <button
        type="button"
        onClick={onPublish}
        disabled={pending || publishBlocked !== null}
        title={publishBlocked ?? undefined}
        className="rounded-lg border border-emerald-600 bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {publishMode === "git" ? "Publish" : "Publish locally"}
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={pending}
        className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60"
      >
        Save draft
      </button>
      <button
        type="button"
        onClick={() => onPreview(false)}
        disabled={pending}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
      >
        {pending ? "Working…" : previewLabel}
      </button>
      {pythonAllowed ? (
        <button type="button" disabled={pending} onClick={() => onPreview(true)} className="rounded-md border border-zinc-300 px-3 py-2 text-sm">
          Preview trusted Python code with colors
        </button>
      ) : null}
    </div>
  );
}
