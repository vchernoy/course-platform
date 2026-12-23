"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { ActionResult } from "@/components/admin/ConfirmActionButton";
import { saveOutlineAction } from "@/lib/admin-outline-actions";
import type { DraftMutationResult } from "@/lib/draft-action-result";
import { serverFailureMessage } from "@/lib/drafts/publish-messages";
import { cleanTitle, newLessonProblem, newPageProblem, OUTLINE_TITLE_MAX, outlineChanges, outlineProblem, type OutlineLesson, type OutlinePage } from "@/lib/outline";

const FIELD = "mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 text-sm text-zinc-900 disabled:bg-zinc-50";
const SMALL = "rounded border border-zinc-300 bg-white px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40";

function moved<T>(rows: readonly T[], from: number, by: number): T[] {
  const out = [...rows];
  const [row] = out.splice(from, 1);
  out.splice(from + by, 0, row!);
  return out;
}

type Props = { offeringSlug: string; outline: OutlineLesson[]; hash: string };

/**
 * A course's outline, changed here and saved all at once: on the live site every save is a commit
 * that shows after the next deploy, so one save for many changes beats many. `hash` says which
 * offering.yaml `outline` is. When the page comes from a newer one the editor starts afresh, and the
 * server's answer stays below it.
 */
export function OutlineEditor(props: Props) {
  const [result, setResult] = useState<DraftMutationResult | null>(null);
  return (
    <>
      <Editor key={props.hash} {...props} setResult={setResult} />
      {result ? <ActionResult result={result} /> : null}
    </>
  );
}

function Editor({ offeringSlug, outline, hash, setResult }: Props & { setResult: (r: DraftMutationResult | null) => void }) {
  const router = useRouter();
  const [rows, setRows] = useState(outline);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const changes = outlineChanges(outline, rows);
  const problem = changes.length ? outlineProblem(outline, rows) : null;
  const off = pending || saved;
  const unsaved = changes.length > 0 && !saved;
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  const change = (next: OutlineLesson[]) => {
    setRows(next);
    setResult(null);
  };
  const changeLesson = (at: number, next: Partial<OutlineLesson>) => change(rows.map((l, i) => (i === at ? { ...l, ...next } : l)));
  const changePage = (at: number, page: number, next: Partial<OutlinePage>) =>
    changeLesson(at, { pages: rows[at]!.pages.map((p, i) => (i === page ? { ...p, ...next } : p)) });

  function save() {
    if (!window.confirm(`Save these changes to the course?\n\n${changes.map((c) => `• ${c}`).join("\n")}`)) return;
    setResult(null);
    startTransition(async () => {
      let r: DraftMutationResult;
      try {
        r = await saveOutlineAction(offeringSlug, rows, hash);
      } catch (e) {
        r = { ok: false, error: serverFailureMessage("The server request", e) };
      }
      setResult(r);
      if (!r.ok) return;
      // Until the page comes from the new outline, more changes would be made to the old one.
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <div>
      <ol className="space-y-5">
        {rows.map((lesson, i) => (
          <li key={lesson.slug} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm" data-outline-lesson={lesson.slug}>
            <Row
              kind="Lesson"
              row={lesson}
              off={off}
              first={i === 0}
              last={i === rows.length - 1}
              onChange={(next) => changeLesson(i, next)}
              onMove={(by) => change(moved(rows, i, by))}
              onDrop={() => change(rows.filter((_, n) => n !== i))}
            />
            <ul className="mt-3 space-y-3 border-l-2 border-zinc-200 pl-4">
              {lesson.pages.map((page, j) => (
                <li key={page.slug} data-outline-page={page.slug}>
                  <Row
                    kind="Page"
                    row={page}
                    // A new lesson hides its pages with itself.
                    hiddenByLesson={lesson.hidden}
                    off={off}
                    first={j === 0}
                    last={j === lesson.pages.length - 1}
                    onChange={(next) => changePage(i, j, next)}
                    onMove={(by) => changeLesson(i, { pages: moved(lesson.pages, j, by) })}
                    onDrop={() => changeLesson(i, { pages: lesson.pages.filter((_, n) => n !== j) })}
                  />
                </li>
              ))}
              <li>
                <AddRow
                  what="page"
                  to={lesson.title}
                  off={off}
                  problem={(slug) => newPageProblem(rows, slug)}
                  onAdd={(title, slug) => changeLesson(i, { pages: [...lesson.pages, { slug, title, hidden: !lesson.isNew, isNew: true }] })}
                />
              </li>
            </ul>
          </li>
        ))}
      </ol>
      <div className="mt-5">
        <AddRow
          what="lesson"
          off={off}
          // Its first page is made with it: a lesson can't be empty.
          problem={(slug) => newLessonProblem(rows, slug) ?? newPageProblem(rows, `${slug}-overview`)}
          onAdd={(title, slug) => change([...rows, { slug, title, hidden: true, isNew: true, pages: [{ slug: `${slug}-overview`, title: "Overview", hidden: false, isNew: true }] }])}
        />
      </div>

      <div className="sticky bottom-0 mt-6 border-t border-zinc-200 bg-white/95 py-4">
        {unsaved ? (
          <ul className="mb-3 max-h-40 list-disc space-y-1 overflow-auto pl-5 text-xs text-zinc-600" aria-label="Unsaved changes">
            {changes.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        ) : null}
        {problem ? <p className="mb-3 text-xs text-red-700">{problem}</p> : null}
        <span className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={save}
            disabled={off || !changes.length || problem !== null}
            className="rounded bg-emerald-800 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? "Saving…" : "Save outline"}
          </button>
          {changes.length && !off ? (
            <button type="button" className={SMALL} onClick={() => change(outline)}>
              Undo all changes
            </button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function Row({ kind, row, hiddenByLesson = false, off, first, last, onChange, onMove, onDrop }: {
  kind: "Lesson" | "Page";
  row: OutlinePage;
  hiddenByLesson?: boolean;
  off: boolean;
  first: boolean;
  last: boolean;
  onChange: (next: Partial<OutlinePage>) => void;
  onMove: (by: -1 | 1) => void;
  /** Takes back an entry that isn't saved yet. Saved ones can only be hidden. */
  onDrop: () => void;
}) {
  const name = `${kind.toLowerCase()} ${row.slug}`;
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
      <label className="min-w-48 flex-1 text-xs font-medium text-zinc-600">
        {kind} title <span className="font-normal text-zinc-400">· {row.slug}</span>
        <input type="text" value={row.title} maxLength={OUTLINE_TITLE_MAX} disabled={off} onChange={(e) => onChange({ title: e.target.value })} className={FIELD} />
      </label>
      {row.isNew ? (
        <span className="flex items-center gap-3 pb-1.5 text-xs text-zinc-600">
          <span className="font-medium text-amber-700">New, hidden</span>
          <button type="button" className={SMALL} disabled={off} onClick={onDrop} aria-label={`Don't add ${name}`}>
            Don&apos;t add
          </button>
        </span>
      ) : (
        <label className="flex items-center gap-1.5 pb-2 text-xs text-zinc-700">
          <input type="checkbox" checked={row.hidden} disabled={off} onChange={(e) => onChange({ hidden: e.target.checked })} aria-label={`Hide ${name} from students`} />
          Hidden
          {!row.hidden && hiddenByLesson ? <span className="text-amber-700">(its lesson is hidden)</span> : null}
          {!row.hidden && !hiddenByLesson && row.opensAt ? <span className="text-zinc-500">opens {row.opensAt.replace("T", " ")}</span> : null}
        </label>
      )}
      <span className="flex gap-1 pb-1">
        <button type="button" className={SMALL} disabled={off || first} onClick={() => onMove(-1)} aria-label={`Move ${name} up`}>↑</button>
        <button type="button" className={SMALL} disabled={off || last} onClick={() => onMove(1)} aria-label={`Move ${name} down`}>↓</button>
      </span>
    </div>
  );
}

function AddRow({ what, to, off, problem, onAdd }: { what: "lesson" | "page"; to?: string; off: boolean; problem: (slug: string) => string | null; onAdd: (title: string, slug: string) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" className={SMALL} disabled={off} onClick={() => setOpen(true)} aria-label={to ? `Add a page to ${to}` : undefined}>
        Add a {what}
      </button>
    );
  }
  function add() {
    const t = cleanTitle(title);
    const s = slug.trim();
    const wrong = t ? problem(s) : "Give it a title.";
    setError(wrong);
    if (wrong) return;
    onAdd(t, s);
    setTitle("");
    setSlug("");
    setOpen(false);
  }
  return (
    <div className="max-w-md rounded-lg border border-zinc-200 bg-zinc-50 p-3" role="group" aria-label={`New ${what}`}>
      <label className="block text-xs font-medium text-zinc-700">
        Title
        <input type="text" value={title} maxLength={OUTLINE_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} disabled={off} autoComplete="off" className={FIELD} />
      </label>
      <label className="mt-2 block text-xs font-medium text-zinc-700">
        Address (it can&apos;t be changed later)
        <input type="text" value={slug} onChange={(e) => setSlug(e.target.value)} disabled={off} autoComplete="off" placeholder={what === "lesson" ? "lesson-10" : "lesson-10-homework"} className={`${FIELD} font-mono`} />
      </label>
      {error ? <p role="alert" className="mt-2 text-xs text-red-700">{error}</p> : null}
      <span className="mt-3 flex gap-2">
        <button type="button" className={SMALL} disabled={off} onClick={add}>Add {what}</button>
        <button type="button" className={SMALL} disabled={off} onClick={() => { setOpen(false); setError(null); }}>Cancel</button>
      </span>
    </div>
  );
}
