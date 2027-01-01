export type Notice = { tone: "ok" | "err"; text: string };

/** The result of the last request. `unsaved`: the editor has text that a good result doesn't cover. */
export function EditorNotice({ notice, unsaved }: { notice: Notice; unsaved: boolean }) {
  const ok = notice.tone === "ok";
  return (
    <div
      role="status"
      className={
        ok
          ? "whitespace-pre-line rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
          : "whitespace-pre-line rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
      }
    >
      {notice.text}
      {ok && unsaved ? "\n\nThe text below has newer changes that aren’t saved." : null}
    </div>
  );
}
