import { setPageDoneAction } from "@/lib/progress-actions";

/** The "Mark as done" toggle under a lesson page (#63). A plain form: works without JavaScript. */
export function MarkDoneButton({ offering, page, done }: { offering: string; page: string; done: boolean }) {
  return (
    <form action={setPageDoneAction} className="mt-10 flex items-center gap-3 border-t border-zinc-200 pt-6" data-mark-done={done ? "done" : "todo"}>
      <input type="hidden" name="offering" value={offering} />
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="done" value={done ? "0" : "1"} />
      {done ? (
        <>
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
            <span aria-hidden="true">✓</span> Done
          </span>
          <button type="submit" className="text-sm text-zinc-600 underline underline-offset-2 hover:text-zinc-900">
            Mark as not done
          </button>
        </>
      ) : (
        <button type="submit" className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50">
          Mark as done
        </button>
      )}
    </form>
  );
}
