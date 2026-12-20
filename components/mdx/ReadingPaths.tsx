import { useEffect, useState } from "react";
import { guidedHref, readKey as key } from "./ReaderShelf";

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


export function ReadingPaths({ paths, ru }: { paths: Path[]; ru: boolean }) {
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
  }, [ids]);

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

  return (
    <section className="not-prose mt-4 rounded-lg border border-teal-200 bg-teal-50/40 px-4 py-3 text-zinc-800">
      <strong>{ru ? "Маршруты чтения" : "Learning paths"}</strong>
      <p className="my-1 text-sm text-zinc-600" role="status">
        {progress.temporary
          ? (ru ? "Хранилище недоступно. Новые отметки могут исчезнуть после перезагрузки." : "Storage unavailable. New marks may disappear on reload.")
          : (ru ? "Отмечайте прочитанное. Отметки сохраняются в этом браузере для всех маршрутов и обоих языков."
            : "Check off articles as you read. Marks stay in this browser across paths and both languages.")}
      </p>
      {paths.map(({ title, steps }) => {
        const count = steps.filter(step => progress.done.has(step.id)).length;
        return (
          <details key={title} className="border-t border-teal-100">
            <summary className="cursor-pointer py-2 font-medium">
              {title} <span className="whitespace-nowrap text-sm text-teal-800">{count} / {steps.length}</span>
            </summary>
            <ol className="mb-2 ml-5 list-decimal text-sm">
              {steps.map(step => (
                <li key={step.id}>
                  <div className="flex items-start gap-2 py-2">
                    <input type="checkbox" className="size-5 shrink-0 accent-teal-700"
                      aria-label={(ru ? "Прочитано · " : "Completed · ") + step.title}
                      checked={progress.done.has(step.id)}
                      onChange={event => change([step.id], event.target.checked)} />
                    <a className="min-w-0 wrap-break-word text-blue-700 underline" href={guidedHref(step.href, title)}>{step.title}</a>
                  </div>
                </li>
              ))}
            </ol>
          </details>
        );
      })}
      {progress.done.size > 0 &&
        <button type="button" className="mt-1 text-sm underline" onClick={() => {
          if (window.confirm(ru ? "Сбросить отметки этих маршрутов на обоих языках?" : "Reset these paths in both languages?")) change(ids, false);
        }}>{ru ? "Сбросить отметки" : "Reset progress"}</button>}
    </section>
  );
}
