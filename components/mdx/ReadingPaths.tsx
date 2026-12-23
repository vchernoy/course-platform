import { useCallback, useEffect, useId, useState } from "react";
import { guidedHref, readKey } from "./ReaderShelf";

type Step = { id: string; title: string; href: string; order: number };
type Path = { title: string; steps: Step[] };

/** Only copy labels and links from public cards rendered on this index. */
export function readingPaths(rows: HTMLElement[]): Path[] {
  const paths = new Map<string, Step[]>();
  for (const row of rows) {
    const { steps, progressId: id } = row.dataset;
    const title = row.getAttribute("aria-label");
    const href = row.getAttribute("href");
    if (!id || !steps || !title || !href?.startsWith("/s/")) continue;
    for (const pair of steps.split("|")) {
      const entry = /^([^=]+)=([1-9]\d{0,3})$/.exec(pair.trim());
      if (!entry) continue;
      const name = entry[1].trim();
      const members = paths.get(name) ?? [];
      if (!name || members.some(step => step.id === id)) continue;
      members.push({ id, title, href, order: Number(entry[2]) });
      paths.set(name, members);
    }
  }
  return Array.from(paths, ([title, steps]) => ({ title, steps: steps.sort((a, b) => a.order - b.order) }));
}

/** `scope`: whose marks (lib/reader-scope.ts). They are read once at the start, so a new reader needs a new `key`. */
export function ReadingPaths({ paths, ru, scope }: { paths: Path[]; ru: boolean; scope?: string }) {
  const key = useCallback((id: string) => readKey(id, scope), [scope]);
  const [open, setOpen] = useState<string | null>(null);
  const panel = useId();
  const [ids] = useState(() => Array.from(new Set(paths.flatMap(path => path.steps.map(step => step.id)))));
  const [progress, setProgress] = useState(() => {
    const done = new Set<string>();
    try {
      for (const id of ids) if (localStorage.getItem(key(id)) === "1") done.add(id);
      return { done, temporary: false };
    } catch { return { done, temporary: true }; }
  });

  useEffect(() => {
    const refresh = () => {
      try {
        const done = new Set(ids.filter(id => localStorage.getItem(key(id)) === "1"));
        setProgress(previous => previous.temporary ? previous : { done, temporary: false });
      } catch { /* retain current marks */ }
    };
    window.addEventListener("storage", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [ids, key]);

  function change(targets: string[], checked: boolean) {
    const done = new Set(progress.done);
    let temporary = progress.temporary;
    for (const id of targets) {
      if (checked) done.add(id);
      else done.delete(id);
      try {
        if (checked) localStorage.setItem(key(id), "1");
        else localStorage.removeItem(key(id));
      } catch { temporary = true; }
    }
    setProgress({ done, temporary });
  }

  const current = paths.find(path => path.title === open);
  return (
    <section className="not-prose mt-4 text-zinc-800">
      <strong className="text-sm font-semibold">{ru ? "Маршруты чтения" : "Learning paths"}</strong>
      <div className="-mx-4 mt-1 flex gap-2.5 overflow-x-auto px-4 py-1 sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] sm:px-0">
        {paths.map(({ title, steps }) => (
          <button key={title} type="button" aria-expanded={title === open} aria-controls={title === open ? panel : undefined}
            onClick={() => setOpen(title === open ? null : title)}
            className="flex w-36 shrink-0 flex-col items-start wrap-break-word hyphens-auto rounded-lg border border-teal-200 bg-teal-50/40 px-3 py-2 text-left text-sm font-medium leading-snug hover:bg-teal-50 aria-expanded:border-teal-700 aria-expanded:bg-teal-50 sm:w-auto">
            <span className="max-w-full">{title}</span>{" "}
            <span className="mt-0.5 whitespace-nowrap text-teal-800">{steps.filter(step => progress.done.has(step.id)).length} / {steps.length}</span>
          </button>
        ))}
      </div>
      {current && (
        <div id={panel} className="mt-2 rounded-lg border border-teal-200 bg-teal-50/40 px-4 py-3">
          <strong>{current.title}</strong>
          <p className="my-1 text-sm text-zinc-600" role="status">
            {progress.temporary
              ? (ru ? "Хранилище недоступно. Новые отметки могут исчезнуть после перезагрузки." : "Storage unavailable. New marks may disappear on reload.")
              : (ru ? "Отмечайте прочитанное. Отметки сохраняются в этом браузере для всех маршрутов и обоих языков."
                : "Check off articles as you read. Marks stay in this browser across paths and both languages.")}
          </p>
          <ol className="mb-2 ml-5 list-decimal text-sm">
            {current.steps.map(step => (
              <li key={step.id}>
                <div className="flex items-start gap-2 py-2">
                  <input type="checkbox" className="size-5 shrink-0 accent-teal-700"
                    aria-label={(ru ? "Прочитано · " : "Completed · ") + step.title}
                    checked={progress.done.has(step.id)}
                    onChange={event => change([step.id], event.target.checked)} />
                  <a className="min-w-0 wrap-break-word text-blue-700 underline" href={guidedHref(step.href, current.title)}>{step.title}</a>
                </div>
              </li>
            ))}
          </ol>
          {progress.done.size > 0 &&
            <button type="button" className="mt-1 text-sm underline" onClick={() => {
              if (window.confirm(ru ? "Сбросить отметки этих маршрутов на обоих языках?" : "Reset these paths in both languages?")) change(ids, false);
            }}>{ru ? "Сбросить отметки" : "Reset progress"}</button>}
        </div>
      )}
    </section>
  );
}
